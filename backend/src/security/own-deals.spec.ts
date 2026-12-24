import { NotFoundException } from "@nestjs/common";
import { of, lastValueFrom } from "rxjs";
import { intersectOrderIds, seesOnlyOwnDeals, visibleOrderIds } from "./own-deals";
import { OwnDealsGuard, OwnDealsListInterceptor } from "./own-deals.guard";

const manager = { id: "m1", role: "SALES_MANAGER" };
const head = { id: "h1", role: "SALES_HEAD" };

function fakePrisma() {
  const requests = [
    { id: "r1", code: "REQ-1", commerceSequence: "00000001", assignedManagerId: "m1", convertedOrderId: "o1" },
    { id: "r2", code: "REQ-2", commerceSequence: "00000002", assignedManagerId: "m2", convertedOrderId: "o2" },
    { id: "r3", code: "REQ-3", commerceSequence: "00000003", assignedManagerId: "m1", convertedOrderId: null },
  ];
  const orders = [
    { id: "o1", code: "ORD-1", referenceNumber: "R1", commerceSequence: "00000001" },
    { id: "o2", code: "ORD-2", referenceNumber: "R2", commerceSequence: "00000002" },
    { id: "o3", code: "ORD-3", referenceNumber: "R3", commerceSequence: "00000003" },
  ];
  const bookings = [{ id: "b2", code: "BKG-2", referenceNumber: "B2", orderId: "o2" }];
  const matchOr = (row: Record<string, unknown>, where: { OR?: Array<Record<string, unknown>> }) =>
    (where.OR ?? []).some((cond) => Object.entries(cond).every(([k, v]) => row[k] === v));
  return {
    request: {
      findMany: async ({ where }: { where: { assignedManagerId: string } }) => requests.filter((r) => r.assignedManagerId === where.assignedManagerId),
      findFirst: async ({ where }: { where: { OR: Array<Record<string, unknown>> } }) => requests.find((r) => matchOr(r, where)) ?? null,
    },
    order: {
      findMany: async ({ where }: { where: { commerceSequence: { in: string[] } } }) => orders.filter((o) => where.commerceSequence.in.includes(o.commerceSequence)),
      findFirst: async ({ where }: { where: { OR: Array<Record<string, unknown>> } }) => orders.find((o) => matchOr(o, where)) ?? null,
    },
    booking: { findFirst: async ({ where }: { where: { OR: Array<Record<string, unknown>> } }) => bookings.find((b) => matchOr(b, where)) ?? null },
  };
}

function httpContext(req: Record<string, unknown>) {
  return { getType: () => "http", switchToHttp: () => ({ getRequest: () => req }) } as never;
}

describe("own-deals policy", () => {
  it("only sales managers are limited to their own deals", () => {
    expect(seesOnlyOwnDeals(manager)).toBe(true);
    expect(seesOnlyOwnDeals(head)).toBe(false);
    expect(seesOnlyOwnDeals({ id: "a", role: "ADMIN" })).toBe(false);
    expect(seesOnlyOwnDeals(null)).toBe(false);
  });

  it("visible orders come from assigned requests (converted order and shared sequence)", async () => {
    const prisma = fakePrisma();
    expect((await visibleOrderIds(prisma as never, manager))!.sort()).toEqual(["o1", "o3"]);
    expect(await visibleOrderIds(prisma as never, head)).toBeNull();
    expect(intersectOrderIds(["o1", "o2"], ["o1"])).toEqual(["o1"]);
    expect(intersectOrderIds(["o1", "o2"], null)).toEqual(["o1", "o2"]);
  });

  it("guard answers 404 for another manager's order, booking or request", async () => {
    const guard = new OwnDealsGuard(fakePrisma() as never);
    const call = (path: string, id: string, user = manager) => guard.canActivate(httpContext({ user, route: { path }, params: { id } }));
    await expect(call("/api/v1/orders/:id", "o1")).resolves.toBe(true);
    await expect(call("/api/v1/orders/:id/travelers", "ORD-3")).resolves.toBe(true);
    await expect(call("/api/v1/orders/:id", "o2")).rejects.toBeInstanceOf(NotFoundException);
    await expect(call("/api/v1/bookings/:id", "b2")).rejects.toBeInstanceOf(NotFoundException);
    await expect(call("/api/v1/requests/:id", "r2")).rejects.toBeInstanceOf(NotFoundException);
    await expect(call("/api/v1/requests/:id", "r1")).resolves.toBe(true);
    await expect(call("/api/v1/orders/:id", "o2", head)).resolves.toBe(true);
    await expect(call("/api/v1/customers/:id", "anything")).resolves.toBe(true);
  });

  it("list interceptor keeps only the manager's rows and corrects the total", async () => {
    const interceptor = new OwnDealsListInterceptor(fakePrisma() as never);
    const body = { items: [{ id: "o1" }, { id: "o2" }, { id: "o3" }], total: 3 };
    const out = await lastValueFrom(
      interceptor.intercept(httpContext({ user: manager, method: "GET", route: { path: "/api/v1/orders" } }), { handle: () => of(body) }) as never,
    );
    expect(out).toEqual({ items: [{ id: "o1" }, { id: "o3" }], total: 2 });
    const untouched = await lastValueFrom(
      interceptor.intercept(httpContext({ user: head, method: "GET", route: { path: "/api/v1/orders" } }), { handle: () => of(body) }) as never,
    );
    expect(untouched).toBe(body);
  });
});
