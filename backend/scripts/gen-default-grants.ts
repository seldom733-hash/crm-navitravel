/**
 * Генерирует SQL-миграцию, которая досоздаёт права ролей по умолчанию
 * из ROLE_PERMISSIONS (только добавление; ничего не отзывает).
 *   npx ts-node --transpile-only scripts/gen-default-grants.ts > prisma/migrations/<name>/migration.sql
 */
import { PERMISSIONS, ROLE_PERMISSIONS } from "../src/security/permissions.constants";

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
// Same titles as SecurityService ROLE_TITLES (roles added to the enum later,
// e.g. SALES_HEAD, are otherwise created only at application startup — after
// migrations — and would get no default grants on a fresh database).
const ROLE_TITLES: Record<string, string> = {
  ADMIN: "Администратор", DIRECTOR: "Директор", FINANCE: "Финансы", MARKETER: "Маркетолог",
  ANALYST: "Аналитик", MODERATOR: "Модератор", SALES_MANAGER: "Менеджер продаж",
  SALES_HEAD: "Начальник отдела продаж", OPERATOR: "Оператор", PARTNER: "Партнёр", BUYER: "Покупатель",
};
const lines: string[] = [];
lines.push("-- CRM: default role grants from ROLE_PERMISSIONS (add-missing only, idempotent).");
lines.push("-- Startup seed does not write RolePermission rows, so on a fresh database the");
lines.push("-- documented defaults (e.g. SALES_HEAD, FINANCE order.close) were missing.");
lines.push("");
lines.push(`INSERT INTO "security"."Role" ("id", "code", "title", "description") VALUES`);
lines.push(Object.keys(ROLE_PERMISSIONS).map((code) => `  (gen_random_uuid()::text, ${q(code)}::"security"."RoleCode", ${q(ROLE_TITLES[code] ?? code)}, ${q(ROLE_TITLES[code] ?? code)})`).join(",\n"));
lines.push(`ON CONFLICT ("code") DO NOTHING;`);
lines.push("");
lines.push(`INSERT INTO "security"."Permission" ("id", "code", "description") VALUES`);
const perms = Object.entries(PERMISSIONS as Record<string, string>);
lines.push(perms.map(([code, d]) => `  (gen_random_uuid(), ${q(code)}, ${q(d)})`).join(",\n"));
lines.push(`ON CONFLICT ("code") DO NOTHING;`);
lines.push("");
const pairs: string[] = [];
for (const [role, codes] of Object.entries(ROLE_PERMISSIONS)) {
  if (role === "ADMIN") continue;
  for (const c of codes as string[]) pairs.push(`  (${q(role)}, ${q(c)})`);
}
lines.push(`INSERT INTO "security"."RolePermission" ("roleId", "permissionId")`);
lines.push(`SELECT r."id", p."id"`);
lines.push(`FROM (VALUES\n${pairs.join(",\n")}\n) AS g(role_code, perm_code)`);
lines.push(`JOIN "security"."Role" r ON r."code"::text = g.role_code`);
lines.push(`JOIN "security"."Permission" p ON p."code" = g.perm_code`);
lines.push(`WHERE NOT EXISTS (`);
lines.push(`  SELECT 1 FROM "security"."RolePermission" rp WHERE rp."roleId" = r."id" AND rp."permissionId" = p."id"`);
lines.push(`);`);
console.log(lines.join("\n"));
