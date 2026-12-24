import { ForbiddenException } from "@nestjs/common";
import { seesOnlyOwnDeals, visibleOrderIds } from "./own-deals";
import { OwnDealsGuard } from "./own-deals.guard";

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

describe("own-deals policy: read all, change own", () => {
  it("only sales managers are limited", () => {
    expect(seesOnlyOwnDeals(manager)).toBe(true);
    expect(seesOnlyOwnDeals(head)).toBe(false);
    expect(seesOnlyOwnDeals({ id: "a", role: "ADMIN" })).toBe(false);
    expect(seesOnlyOwnDeals(null)).toBe(false);
  });

  it("own orders come from assigned requests (converted order and shared sequence)", async () => {
    const prisma = fakePrisma();
    expect((await visibleOrderIds(prisma as never, manager))!.sort()).toEqual(["o1", "o3"]);
    expect(await visibleOrderIds(prisma as never, head)).toBeNull();
  });

  const guard = () => new OwnDealsGuard(fakePrisma() as never);
  const call = (method: string, path: string, id: string, user = manager) =>
    guard().canActivate(httpContext({ user, method, route: { path }, params: { id } }));

  it("reading another manager's deal is allowed", async () => {
    await expect(call("GET", "/api/v1/orders/:id", "o2")).resolves.toBe(true);
    await expect(call("GET", "/api/v1/bookings/:id", "b2")).resolves.toBe(true);
    await expect(call("GET", "/api/v1/requests/:id", "REQ-2")).resolves.toBe(true);
  });

  it("changing another manager's order, booking or request answers 403", async () => {
    await expect(call("POST", "/api/v1/orders/:id/close", "ORD-2")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(call("PATCH", "/api/v1/bookings/:id", "B2")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(call("POST", "/api/v1/requests/:id/accept", "00000002")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(call("DELETE", "/api/v1/orders/:id/travelers/:travelerId", "o2")).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("changing an own deal, an unknown id, or as another role is allowed", async () => {
    await expect(call("POST", "/api/v1/orders/:id/close", "o1")).resolves.toBe(true);
    await expect(call("PATCH", "/api/v1/orders/:id/travelers", "ORD-3")).resolves.toBe(true);
    await expect(call("POST", "/api/v1/requests/:id/accept", "r1")).resolves.toBe(true);
    await expect(call("POST", "/api/v1/orders/:id/close", "missing")).resolves.toBe(true);
    await expect(call("POST", "/api/v1/orders/:id/close", "o2", head)).resolves.toBe(true);
    await expect(call("POST", "/api/v1/customers/:id", "x")).resolves.toBe(true);
  });
});
