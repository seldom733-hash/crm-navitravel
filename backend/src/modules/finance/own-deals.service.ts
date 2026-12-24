import { ForbiddenException, Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { seesOnlyOwnDeals, visibleOrderIds, type ScopedUser } from "../../security/own-deals";

export { READ_ONLY_MESSAGE } from "../../security/own-deals.guard";
import { READ_ONLY_MESSAGE } from "../../security/own-deals.guard";

/**
 * Server side of the own-deals policy for finance endpoints: a sales manager
 * reads every deal, but a change to another manager's deal answers 403.
 */
@Injectable()
export class OwnDealsService {
  constructor(private readonly prisma: PrismaService) {}

  restricted(user: ScopedUser | null | undefined): boolean {
    return seesOnlyOwnDeals(user);
  }

  /** 403 unless the order belongs to one of the user's deals. */
  async assertOrder(user: ScopedUser | null | undefined, orderId: string | null | undefined): Promise<void> {
    const allowed = await visibleOrderIds(this.prisma, user);
    if (allowed === null) return;
    if (!orderId || !allowed.includes(orderId)) throw new ForbiddenException(READ_ONLY_MESSAGE);
  }

  /** 403 unless the deal is assigned to the user. */
  assertDeal(user: ScopedUser | null | undefined, deal: { managerId: string | null } | null | undefined): void {
    if (!seesOnlyOwnDeals(user) || !deal) return;
    if (deal.managerId !== user!.id) throw new ForbiddenException(READ_ONLY_MESSAGE);
  }

  /** 403 unless the client payment (code or id) is on one of the user's deals. */
  async assertPayment(user: ScopedUser | null | undefined, codeOrId: string): Promise<void> {
    if (!seesOnlyOwnDeals(user)) return;
    const row = await this.prisma.payment.findFirst({ where: { OR: [{ code: codeOrId }, { id: codeOrId }] }, select: { orderId: true } });
    if (row) await this.assertOrder(user, row.orderId);
  }

  /** 403 unless the client refund (code) is on one of the user's deals. */
  async assertRefund(user: ScopedUser | null | undefined, code: string): Promise<void> {
    if (!seesOnlyOwnDeals(user)) return;
    const row = await this.prisma.refund.findFirst({ where: { OR: [{ code }, { id: code }] }, select: { orderId: true } });
    if (row) await this.assertOrder(user, row.orderId);
  }

  /** 403 unless the supplier payment (code or id) is on one of the user's deals. */
  async assertSupplierPayment(user: ScopedUser | null | undefined, codeOrId: string): Promise<void> {
    if (!seesOnlyOwnDeals(user)) return;
    const row = await this.prisma.supplierPayout.findFirst({ where: { OR: [{ code: codeOrId }, { id: codeOrId }] }, select: { orderId: true } });
    if (row?.orderId) await this.assertOrder(user, row.orderId);
  }
}
