import type { PrismaService } from "../prisma/prisma.service";

/**
 * Own-deals policy: roles that work only with the deals they are responsible
 * for. A deal belongs to the manager set as Request.assignedManagerId; its
 * order is found through Request.convertedOrderId or the shared
 * commerceSequence.
 *
 * Enforced on the server, so a manager cannot read another manager's deal,
 * payment, refund or supplier payment by changing a filter or an address.
 */
export const OWN_DEALS_ONLY_ROLES: readonly string[] = ["SALES_MANAGER"];

export interface ScopedUser {
  id: string;
  role: string;
}

export function seesOnlyOwnDeals(user: ScopedUser | null | undefined): boolean {
  return Boolean(user && OWN_DEALS_ONLY_ROLES.includes(user.role));
}

/**
 * Order ids of the deals assigned to the user, or null when the user's role
 * sees every deal. An empty array means "nothing is visible".
 */
export async function visibleOrderIds(
  prisma: Pick<PrismaService, "request" | "order">,
  user: ScopedUser | null | undefined,
): Promise<string[] | null> {
  if (!seesOnlyOwnDeals(user)) return null;
  const requests = await prisma.request.findMany({
    where: { assignedManagerId: user!.id },
    select: { convertedOrderId: true, commerceSequence: true },
  });
  const ids = new Set(requests.map((r) => r.convertedOrderId).filter((id): id is string => Boolean(id)));
  const sequences = requests.map((r) => r.commerceSequence).filter((s): s is string => Boolean(s));
  if (sequences.length > 0) {
    const orders = await prisma.order.findMany({ where: { commerceSequence: { in: sequences } }, select: { id: true } });
    for (const order of orders) ids.add(order.id);
  }
  return [...ids];
}

/** Keeps only the ids the user may see; null (sees all) keeps the list as is. */
export function intersectOrderIds(ids: string[], allowed: string[] | null): string[] {
  if (allowed === null) return ids;
  const keep = new Set(allowed);
  return ids.filter((id) => keep.has(id));
}
