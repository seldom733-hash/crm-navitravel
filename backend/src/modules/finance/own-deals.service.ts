import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { seesOnlyOwnDeals, visibleOrderIds, type ScopedUser } from "../../security/own-deals";

/**
 * Server side of the own-deals policy for finance endpoints.
 * Another manager's record answers "not found", the same as a missing one,
 * so a code or an address tells nothing about deals the user may not see.
 */
@Injectable()
export class OwnDealsService {
  constructor(private readonly prisma: PrismaService) {}

  restricted(user: ScopedUser | null | undefined): boolean {
    return seesOnlyOwnDeals(user);
  }

  /** Order ids the user may see, or null when the role sees every deal. */
  orderIds(user: ScopedUser | null | undefined): Promise<string[] | null> {
    return visibleOrderIds(this.prisma, user);
  }

  /** Throws 404 unless the order belongs to one of the user's deals. */
  async assertOrder(user: ScopedUser | null | undefined, orderId: string | null | undefined): Promise<void> {
    const allowed = await this.orderIds(user);
    if (allowed === null) return;
    if (!orderId || !allowed.includes(orderId)) throw new NotFoundException("Not found");
  }

  /** Throws 404 unless the deal (by commerce sequence or code) is assigned to the user. */
  assertDeal(user: ScopedUser | null | undefined, deal: { managerId: string | null } | null | undefined): void {
    if (!seesOnlyOwnDeals(user)) return;
    if (!deal || deal.managerId !== user!.id) throw new NotFoundException("Not found");
  }

  /** 404 unless the client payment (code or id) is on one of the user's deals. */
  async assertPayment(user: ScopedUser | null | undefined, codeOrId: string): Promise<void> {
    if (!seesOnlyOwnDeals(user)) return;
    const row = await this.prisma.payment.findFirst({ where: { OR: [{ code: codeOrId }, { id: codeOrId }] }, select: { orderId: true } });
    await this.assertOrder(user, row?.orderId);
  }

  /** 404 unless the client refund (code) is on one of the user's deals. */
  async assertRefund(user: ScopedUser | null | undefined, code: string): Promise<void> {
    if (!seesOnlyOwnDeals(user)) return;
    const row = await this.prisma.refund.findFirst({ where: { OR: [{ code }, { id: code }] }, select: { orderId: true } });
    await this.assertOrder(user, row?.orderId);
  }

  /** 404 unless the supplier payment (code or id) is on one of the user's deals. */
  async assertSupplierPayment(user: ScopedUser | null | undefined, codeOrId: string): Promise<void> {
    if (!seesOnlyOwnDeals(user)) return;
    const row = await this.prisma.supplierPayout.findFirst({ where: { OR: [{ code: codeOrId }, { id: codeOrId }] }, select: { orderId: true } });
    await this.assertOrder(user, row?.orderId);
  }
}
