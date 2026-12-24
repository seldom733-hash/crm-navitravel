import type { PrismaService } from "../prisma/prisma.service";

/**
 * Own-deals policy: a sales manager sees every deal but changes only the
 * deals assigned to them. A deal belongs to the manager set as
 * Request.assignedManagerId; its order is found through
 * Request.convertedOrderId or the shared commerceSequence.
 *
 * Enforced on the server: a change to another manager's deal, its payments,
 * refunds, supplier payments, order, booking or request answers 403.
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
 * Order ids of the deals the user may change, or null when the user's role
 * may change every deal. An empty array means "none".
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
