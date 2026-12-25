import { Injectable, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcryptjs";
import { PrismaService } from "../../prisma/prisma.service";
import { SecurityService } from "../security.service";
import { RoleCode, UserStatus } from "../../generated/prisma/enums";
import { normalizePhoneE164 } from "../../shared/phone/phone";
import type { Prisma } from "../../generated/prisma/client";
import type { Request } from "express";

export interface AuthUser {
  id: string;
  code: string;
  username: string;
  /** M4.3 (ADR-0016): canonical E.164 login identity; null — legacy-аккаунт без backfill. */
  phone: string | null;
  email: string | null;
  fullName: string | null;
  status: UserStatus;
  role: RoleCode;
  roleTitle: string;
  partnerId: string | null;
  customerId: string | null;
  permissions: string[];
}

export interface LoginResult {
  accessToken: string;
  user: AuthUser;
}

/**
 * AuthModule (Phase 2): регистрация/вход по паролю (bcrypt), JWT-токены,
 * /auth/me со свежими правами роли (права читаются из БД, а не из токена —
 * смена роли применяется немедленно).
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly security: SecurityService,
    private readonly jwt: JwtService,
  ) {}

  /**
   * Вход: проверка пароля, выдача JWT.
   *
   * M4.3 §12 — задокументированный lookup-приоритет (без перекрёстной
   * неоднозначности):
   *   1. canonical phone → User.loginPhone (phone-first identity);
   *   2. legacy username → точное совпадение, затем lowercase (compatibility).
   * Email НЕ является login identity: email-ввод работает только как legacy
   * username-равенство (историческое поведение username=email при регистрации),
   * НОВЫЙ email-lookup не вводится. Если canonical-телефон не найден среди
   * loginPhone — fallback на username-путь сохраняет legacy-совместимость
   * (username, буквально совпадающий со строкой телефона).
   */
  async login(identifier: string, password: string): Promise<LoginResult> {
    const raw = (identifier ?? "").trim();
    // Case-insensitive lookup: email-логины регистронезависимы (Seldom733@… = seldom733@…).
    // Приоритет — точное совпадение; при промахе — поиск в нижнем регистре.
    const canonicalPhone = normalizePhoneE164(raw);
    let loginVia: "loginPhone" | "username" = "username";
    let user = canonicalPhone
      ? await this.prisma.user.findUnique({
          where: { loginPhone: canonicalPhone },
          include: { role: true },
        })
      : null;
    if (user) {
      loginVia = "loginPhone";
    } else {
      user = await this.prisma.user.findUnique({
        where: { username: raw },
        include: { role: true },
      });
      if (!user && raw.toLowerCase() !== raw) {
        user = await this.prisma.user.findFirst({
          where: { username: raw.toLowerCase() },
          include: { role: true },
        });
      }
    }
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new UnauthorizedException("Invalid username or password");
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException("Account is not active");
    }

    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.security.audit(this.prisma as unknown as Prisma.TransactionClient, {
      userId: user.id,
      username: user.username,
      action: "auth.login",
      resource: "User",
      resourceId: user.id,
      // M4.3 §33: наблюдаемость phone-first входа (без PII телефона в details —
      // только путь идентификации; сам canonical телефон не логируется).
      details: { via: loginVia },
    });

    return this.buildSession(user);
  }

  /**
   * Step 2.17 — реальная revocation: инкремент tokenVersion инвалидирует ВСЕ
   * ранее выданные JWT (payload.tv !== tokenVersion → 401 в me()). Вызывается
   * при logout. Идемпотентна: повторный вызов — ещё один инкремент, безопасен.
   */
  async revokeSession(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
  }

  /**
   * Текущий пользователь + его актуальные права.
   * Step 1.9 §12: НЕ-ACTIVE пользователь (INACTIVE/LOCKED) не сохраняет
   * действующий доступ — любой защищённый запрос с его токеном отклоняется
   * (guard вызывает me() на каждый запрос).
   */
  /**
   * Step 2.17 — сессионная проба для cookie-аутентификации (GET /auth/session).
   * Токен из Authorization: Bearer ИЛИ HttpOnly cookie navitravel.auth; проверка
   * tv (revocation) и ACTIVE. Любая ошибка → null (public, без исключений).
   */
  async sessionUser(req: Request): Promise<AuthUser | null> {
    let token: string | undefined;
    const [type, headerToken] = req.headers.authorization?.split(" ") ?? [];
    if (type === "Bearer" && headerToken) {
      token = headerToken;
    } else {
      const cookie = (req.headers.cookie ?? "")
        .split(";")
        .map((c) => c.trim())
        .find((c) => c.startsWith("navitravel.auth="))
        ?.slice("navitravel.auth=".length);
      token = cookie ? decodeURIComponent(cookie) : undefined;
    }
    if (!token) return null;
    try {
      const payload = await this.jwt.verifyAsync<{ sub?: string; tv?: number }>(token);
      if (!payload.sub) return null;
      return await this.me(payload.sub, payload.tv);
    } catch {
      return null; // невалидный/истёкший/revoked/INACTIVE → null, не 401
    }
  }

  async me(userId: string, tokenVersion?: number): Promise<AuthUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { role: true },
    });
    if (!user) throw new UnauthorizedException("User not found");
    if (user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException("Account is not active");
    }
    // Step 2.17: tokenVersion revocation. Токен, выданный до logout/revoke,
    // имеет старое tv — отклоняется, даже если JWT ещё не истёк.
    // STRICT REVIEW FIX: missing/legacy tv-claim трактуется как tv=0 (fail-safe).
    // Раньше `tokenVersion !== undefined` пропускал токены БЕЗ tv-claim — после
    // logout (tokenVersion=1) legacy-токен (без tv) оставался валидным, нарушая
    // контракт «все ранее выданные JWT мгновенно 401». Теперь: legacy-токен
    // работает только пока tokenVersion=0 (до первого logout); после ЛЮБОГО
    // logout все токены без tv-claim отклоняются. Обратная совместимость
    // сохранена (все токены, issued после 2.17, содержат tv).
    if (user.tokenVersion !== (tokenVersion ?? 0)) {
      throw new UnauthorizedException("Session has been revoked");
    }
    return this.toAuthUser(user);
  }

  /** Выдача JWT (статистически бессрочный refresh не вводим — Phase 2 короткий). */
  private async buildSession(user: {
    id: string;
    code: string;
    username: string;
    loginPhone: string | null;
    email: string | null;
    fullName: string | null;
    status: UserStatus;
    role: { code: RoleCode; title: string };
    partnerId: string | null;
    customerId: string | null;
    tokenVersion: number;
  }): Promise<LoginResult> {
    // Step 2.17: tv (tokenVersion) в JWT — logout/revoke инвалидирует сессии.
    const payload = { sub: user.id, username: user.username, role: user.role.code, tv: user.tokenVersion };
    const accessToken = await this.jwt.signAsync(payload);
    const authUser = await this.toAuthUser(user);
    return { accessToken, user: authUser };
  }

  private async toAuthUser(user: {
    id: string;
    code: string;
    username: string;
    loginPhone: string | null;
    email: string | null;
    fullName: string | null;
    status: UserStatus;
    role: { code: RoleCode; title: string };
    partnerId: string | null;
    customerId: string | null;
  }): Promise<AuthUser> {
    const permissions = await this.security.permissionsOf(user.id);
    return {
      id: user.id,
      code: user.code,
      username: user.username,
      phone: user.loginPhone,
      email: user.email,
      fullName: user.fullName,
      status: user.status,
      role: user.role.code,
      roleTitle: user.role.title,
      partnerId: user.partnerId,
      customerId: user.customerId,
      permissions,
    };
  }
}
