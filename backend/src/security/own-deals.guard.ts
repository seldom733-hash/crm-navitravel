import { CallHandler, CanActivate, ExecutionContext, Injectable, NestInterceptor, NotFoundException } from "@nestjs/common";
import { Observable, from, map, switchMap } from "rxjs";
import { PrismaService } from "../prisma/prisma.service";
import { seesOnlyOwnDeals, visibleOrderIds, type ScopedUser } from "./own-deals";

type Kind = "order" | "booking" | "request";

/** Route templates (as Express stores them) that address one deal entity by :id. */
const ENTITY_ROUTE = /\/(orders|bookings|requests)\/:id(?:\/|$)/;
/** List routes whose `items` are filtered to the user's own deals. */
const LIST_ROUTE = /\/(orders|bookings|requests)(?:\/export)?$/;

function routePath(req: { route?: { path?: string } }): string {
  return req.route?.path ?? "";
}

function kindOf(segment: string): Kind {
  return segment === "orders" ? "order" : segment === "bookings" ? "booking" : "request";
}

/**
 * Own-deals policy for orders, bookings and requests addressed by id:
 * a sales manager gets 404 for an entity of a deal assigned to someone else.
 * Runs after JwtAuthGuard and PermissionsGuard (APP_GUARD order).
 */
@Injectable()
export class OwnDealsGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const req = context.switchToHttp().getRequest<{ user?: ScopedUser; route?: { path?: string }; params?: Record<string, string> }>();
    if (!seesOnlyOwnDeals(req.user)) return true;
    const match = ENTITY_ROUTE.exec(routePath(req));
    const id = req.params?.id;
    if (!match || !id) return true;
    if (await this.owns(req.user!, kindOf(match[1]), id)) return true;
    throw new NotFoundException("Not found");
  }

  private async owns(user: ScopedUser, kind: Kind, id: string): Promise<boolean> {
    if (kind === "request") {
      const request = await this.prisma.request.findFirst({
        where: { OR: [{ id }, { code: id }, { commerceSequence: id }] },
        select: { assignedManagerId: true },
      });
      return request?.assignedManagerId === user.id;
    }
    let orderId: string | null | undefined;
    if (kind === "order") {
      const order = await this.prisma.order.findFirst({ where: { OR: [{ id }, { code: id }, { referenceNumber: id }] }, select: { id: true } });
      orderId = order?.id;
    } else {
      const booking = await this.prisma.booking.findFirst({ where: { OR: [{ id }, { code: id }, { referenceNumber: id }] }, select: { orderId: true } });
      orderId = booking?.orderId;
    }
    if (!orderId) return false;
    const allowed = await visibleOrderIds(this.prisma, user);
    return allowed === null || allowed.includes(orderId);
  }
}

/**
 * Own-deals policy for list routes of orders, bookings and requests: the
 * page keeps only rows of the user's own deals. (Totals are then those of
 * the visible rows on the page.)
 */
@Injectable()
export class OwnDealsListInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();
    const req = context.switchToHttp().getRequest<{ user?: ScopedUser; route?: { path?: string }; method?: string }>();
    const match = req.method === "GET" ? LIST_ROUTE.exec(routePath(req)) : null;
    if (!match || !seesOnlyOwnDeals(req.user)) return next.handle();
    const kind = kindOf(match[1]);
    const user = req.user!;
    return from(visibleOrderIds(this.prisma, user)).pipe(
      switchMap((allowed) => next.handle().pipe(map((body) => filterBody(body, kind, user, new Set(allowed ?? []))))),
    );
  }
}

function filterBody(body: unknown, kind: Kind, user: ScopedUser, orderIds: Set<string>): unknown {
  if (!body || typeof body !== "object" || !Array.isArray((body as { items?: unknown }).items)) return body;
  const page = body as { items: Array<Record<string, unknown>>; total?: number };
  const keep = page.items.filter((row) => {
    if (kind === "request") return row.assignedManagerId === user.id || (typeof row.convertedOrderId === "string" && orderIds.has(row.convertedOrderId));
    const orderId = kind === "order" ? row.id : row.orderId;
    return typeof orderId === "string" && orderIds.has(orderId);
  });
  const removed = page.items.length - keep.length;
  return { ...page, items: keep, ...(typeof page.total === "number" ? { total: Math.max(0, page.total - removed) } : {}) };
}
