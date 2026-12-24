import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { seesOnlyOwnDeals, visibleOrderIds, type ScopedUser } from "./own-deals";

type Kind = "order" | "booking" | "request";

/** Route templates (as Express stores them) that address one deal entity by :id. */
const ENTITY_ROUTE = /\/(orders|bookings|requests)\/:id(?:\/|$)/;
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const READ_ONLY_MESSAGE = "Сделка другого менеджера: только просмотр";

function kindOf(segment: string): Kind {
  return segment === "orders" ? "order" : segment === "bookings" ? "booking" : "request";
}

/**
 * Own-deals policy for orders, bookings and requests addressed by id: a sales
 * manager reads every deal, but a change (POST, PATCH, PUT, DELETE) to an
 * entity of a deal assigned to someone else answers 403.
 * Runs after JwtAuthGuard and PermissionsGuard (APP_GUARD order).
 */
@Injectable()
export class OwnDealsGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const req = context.switchToHttp().getRequest<{ user?: ScopedUser; method?: string; route?: { path?: string }; params?: Record<string, string> }>();
    if (READ_METHODS.has((req.method ?? "GET").toUpperCase())) return true;
    if (!seesOnlyOwnDeals(req.user)) return true;
    const match = ENTITY_ROUTE.exec(req.route?.path ?? "");
    const id = req.params?.id;
    if (!match || !id) return true;
    if (await this.owns(req.user!, kindOf(match[1]), id)) return true;
    throw new ForbiddenException(READ_ONLY_MESSAGE);
  }

  private async owns(user: ScopedUser, kind: Kind, id: string): Promise<boolean> {
    if (kind === "request") {
      const request = await this.prisma.request.findFirst({
        where: { OR: [{ id }, { code: id }, { commerceSequence: id }] },
        select: { assignedManagerId: true },
      });
      // An unknown id is left to the route itself (it answers 404).
      return !request || request.assignedManagerId === user.id;
    }
    let orderId: string | null | undefined;
    if (kind === "order") {
      const order = await this.prisma.order.findFirst({ where: { OR: [{ id }, { code: id }, { referenceNumber: id }] }, select: { id: true } });
      if (!order) return true;
      orderId = order.id;
    } else {
      const booking = await this.prisma.booking.findFirst({ where: { OR: [{ id }, { code: id }, { referenceNumber: id }] }, select: { orderId: true } });
      if (!booking) return true;
      orderId = booking.orderId;
    }
    if (!orderId) return false;
    const allowed = await visibleOrderIds(this.prisma, user);
    return allowed === null || allowed.includes(orderId);
  }
}
