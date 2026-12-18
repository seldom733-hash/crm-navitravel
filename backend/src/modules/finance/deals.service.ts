import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { resolveDealCost } from "./deal-cost";

type DealQuery = {
  search?: string;
  stage?: string;
  scope?: string;
  state?: string;
  viewerId?: string;
  cancellationReason?: string;
  settlementStatus?: string;
  status?: string;
  statusGroup?: string;
  supplierId?: string;
  country?: string;
  manager?: string;
  clientPayment?: string;
  hasClientDebt?: string;
  supplierPayment?: string;
  financialStatus?: string;
  marginRisk?: string;
  serviceType?: string;
  dateFrom?: string;
  dateTo?: string;
  dateField?: "createdAt" | "serviceDate" | "financial";
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDirection?: "asc" | "desc";
};

export function computeDealIncome(input: {
  isCancelledDeal: boolean;
  completed: boolean;
  sales: number;
  cost: number;
  clientReceived: number;
  clientRefunded: number;
  supplierPaid: number;
  supplierRefunded: number;
  clientWriteOff: number;
  /** Recognised client penalty (0 for WAIVED/absent settlement). */
  clientPenalty?: number;
  /** Recognised supplier penalty (0 for WAIVED/absent settlement). */
  supplierPenalty?: number;
}) {
  const { isCancelledDeal, completed, sales, cost, clientReceived, clientRefunded, supplierPaid, supplierRefunded, clientWriteOff } = input;
  if (isCancelledDeal) {
    const cancellationResult = (clientReceived - clientRefunded) - (supplierPaid - supplierRefunded);
    // Owner rule: cancelled income is the recognised penalty spread, not the
    // incidental cash difference (which can be zero before supplier payouts).
    const currentIncome = input.clientPenalty === undefined && input.supplierPenalty === undefined
      ? 0
      : (input.clientPenalty ?? 0) - (input.supplierPenalty ?? 0);
    return { expectedIncome: 0, currentIncome, cancellationResult, cancellationIncome: Math.max(0, cancellationResult), cancellationLoss: Math.min(0, cancellationResult), writeOffExpense: Math.max(0, clientWriteOff), cancelledSalesAmount: sales, lostIncome: Math.max(0, sales - cost - cancellationResult) };
  }
  if (completed) {
    const recognizedRevenue = sales - clientRefunded;
    const recognizedCost = cost - supplierRefunded;
    return { expectedIncome: 0, currentIncome: recognizedRevenue - recognizedCost - Math.max(0, clientWriteOff), cancellationResult: 0, cancellationIncome: 0, cancellationLoss: 0, writeOffExpense: Math.max(0, clientWriteOff), cancelledSalesAmount: 0, lostIncome: 0 };
  }
  return { expectedIncome: sales - cost, currentIncome: 0, cancellationResult: 0, cancellationIncome: 0, cancellationLoss: 0, writeOffExpense: 0, cancelledSalesAmount: 0, lostIncome: 0 };
}

type DealRow = {
  sequence: string;
  requestId: string;
  requestCode: string;
  requestType: string | null;
  primarySupplierCode: string | null;
  orderId: string | null;
  orderCode: string | null;
  bookingId: string | null;
  bookingCode: string | null;
  bookingStatus: string | null;
  bookingCompletedAt: string | null;
  bookings: Array<{ id: string; code: string; status: string; serviceDate: string | null; completedAt: string | null }>;
  stage: "REQUEST" | "ORDER" | "BOOKING";
  stageLabel: string;
  status: string;
  orderStatus: string | null;
  closedAt: string | null;
  statusLabel: string;
  customerId: string | null;
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  productId: string | null;
  productType: string | null;
  productTitle: string;
  supplierId: string | null;
  supplierCode: string | null;
  supplierName: string | null;
  manager: string | null;
  managerId: string | null;
  travelerCount: number | null;
  serviceDate: string | null;
  createdAt: string;
  salesAmount: string;
  costAmount: string;
  grossMargin: string;
  settlementStatus: string | null;
  supplierBasePrice: string;
  supplierBaseCurrency: string;
  supplierBasePriceAzn: string;
  channel: string;
  trip: { country: string | null; dateFrom: string | null; dateTo: string | null; nights: number | null; adults: number | null; children: number | null };
  services: Array<{ id: string; title: string; type: string; serviceDate: string | null; dateFrom?: string | null; dateTo?: string | null; supplierName?: string | null; clientPrice: string; cost: string; income: string; mediaId: string | null }>;
  markupAmount: string;
  commissionAmount: string;
  clientReceived: string;
  clientDebt: string;
  clientRefunded: string;
  clientRefundPending: string;
  clientRefundTotal: string;
  supplierPaid: string;
  supplierDebt: string;
  supplierRefunded: string;
  supplierRefundDue: string;
  clientPenalty: string;
  supplierPenalty: string;
  expectedIncome: string;
  currentIncome: string;
  cancelledSalesAmount: string;
  lostIncome: string;
  currency: string;
  financialStatus: string;
  paymentStatus: string;
  supplierPaymentStatus: string;
  cancellationReason: string | null;
  isCancelledDeal: boolean;
  cancellationIncome: string;
  cancellationLoss: string;
  writeOffExpense: string;
  cancellationResult: string;
  payments: Array<{ id: string; code: string; amount: string; currency: string; status: string; method: string | null; date: string }>;
  refunds: Array<{ id: string; code: string; amount: string; currency: string; status: string; date: string; method: string | null }>;
  payouts: Array<{ id: string; code: string; amount: string; currency: string; status: string; direction: string; date: string }>;
};

const money = (value: Prisma.Decimal | string | number | null | undefined) => Number(value ?? 0);
const fixed = (value: number) => (Math.round(value * 100) / 100).toFixed(2);
const digits = (value: string) => value.replace(/\D/g, "");
const dateOrNull = (value: Date | null | undefined) => (value ? value.toISOString() : null);

@Injectable()
export class DealsService {
  constructor(private readonly prisma: PrismaService) {}


  async history(sequence: string) {
    const request = await this.prisma.request.findFirst({ where: { commerceSequence: sequence }, select: { id: true } });
    const orders = await this.prisma.order.findMany({ where: { commerceSequence: sequence }, select: { id: true } });
    const orderIds = orders.map((o) => o.id);
    const [bookings, payments, refunds, payouts] = await Promise.all([
      orderIds.length ? this.prisma.booking.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }) : [],
      orderIds.length ? this.prisma.payment.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }) : [],
      orderIds.length ? this.prisma.refund.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }) : [],
      orderIds.length ? this.prisma.supplierPayout.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }) : [],
    ]);
    const bookingIds = bookings.map((b) => b.id);
    const [orderHistory, requestHistory, bookingHistory] = await Promise.all([
      orderIds.length ? this.prisma.orderHistory.findMany({ where: { orderId: { in: orderIds } }, orderBy: { createdAt: "desc" }, take: 500 }) : [],
      request ? this.prisma.requestHistory.findMany({ where: { requestId: request.id }, orderBy: { createdAt: "desc" }, take: 500 }) : [],
      bookingIds.length ? this.prisma.bookingHistory.findMany({ where: { bookingId: { in: bookingIds } }, orderBy: { createdAt: "desc" }, take: 500 }) : [],
    ]);
    const ids = [request?.id, ...orderIds, ...bookingIds, ...payments.map((p) => p.id), ...refunds.map((r) => r.id), ...payouts.map((p) => p.id)].filter((id): id is string => Boolean(id));
    const audit = ids.length ? await this.prisma.auditLog.findMany({ where: { resourceId: { in: ids } }, orderBy: { createdAt: "desc" }, take: 500, include: { user: { select: { username: true } } } }) : [];
    const items = [
      ...audit.map((a) => ({ id: a.id, createdAt: a.createdAt.toISOString(), actorName: a.username ?? a.user?.username ?? "Система", action: a.action, resource: a.resource, resourceId: a.resourceId, details: a.details })),
      ...orderHistory.map((h: any) => ({ id: h.id, createdAt: h.createdAt.toISOString(), actorName: h.actorName ?? "Система", action: h.action, resource: "Order", resourceId: h.orderId, details: h.fields ?? { from: h.from, to: h.to, comment: h.comment } })),
      ...requestHistory.map((h: any) => ({ id: h.id, createdAt: h.createdAt.toISOString(), actorName: h.actorName ?? "Система", action: h.action, resource: "Request", resourceId: h.requestId, details: { from: h.from, to: h.to, comment: h.comment } })),
      ...bookingHistory.map((h: any) => ({ id: h.id, createdAt: h.createdAt.toISOString(), actorName: h.actorName ?? "Система", action: h.action, resource: "Booking", resourceId: h.bookingId, details: h.fields ?? { from: h.from, to: h.to, comment: h.comment } })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return { items };
  }

  async list(query: DealQuery) {
    const all = await this.loadRows();
    const filtered = this.filter(all, query);
    const sorted = this.sort(filtered, query);
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));
    const start = (page - 1) * pageSize;
    const facetRows = all;
    const countries = [...new Set(facetRows.map((row) => row.trip.country).filter((value): value is string => Boolean(value)))].sort();
    const managers = [...new Set(facetRows.map((row) => row.manager).filter((value): value is string => Boolean(value)))].sort();
    const managerUsers = await this.prisma.user.findMany({ where: { status: "ACTIVE", role: { code: "SALES_MANAGER" } }, select: { fullName: true, username: true } });
    for (const user of managerUsers) {
      const name = user.fullName ?? user.username;
      if (!managers.includes(name)) managers.push(name);
    }
    managers.sort((a, b) => a.localeCompare(b));
    const supplierMap = new Map<string, string>();
    for (const row of facetRows) {
      const key = row.supplierId ?? row.supplierCode;
      if (key) supplierMap.set(key, row.supplierName ?? row.supplierCode ?? key);
    }
    return {
      items: sorted.slice(start, start + pageSize),
      total: sorted.length,
      page,
      pageSize,
      hasMore: start + pageSize < sorted.length,
      kpi: this.kpi(filtered),
      facets: {
        countries,
        managers,
        suppliers: [...supplierMap.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
      },
    };
  }

  async updateServiceAmounts(
    sequence: string,
    serviceId: string,
    input: { salePrice?: number; costPrice?: number },
    actor?: { id?: string; username?: string } | null,
  ) {
    const salePrice = Number(input.salePrice);
    const costPrice = Number(input.costPrice);
    if (!Number.isFinite(salePrice) || salePrice < 0) throw new BadRequestException("salePrice must be a non-negative number");
    if (!Number.isFinite(costPrice) || costPrice < 0) throw new BadRequestException("costPrice must be a non-negative number");
    const request = await this.prisma.request.findFirst({
      where: { OR: [{ commerceSequence: sequence }, { referenceNumber: sequence }] },
      select: { id: true, convertedOrderId: true, commercialSnapshot: true },
    });
    if (!request) throw new NotFoundException(`Deal ${sequence} not found`);
    const service = await this.prisma.requestService.findUnique({ where: { id: serviceId } });
    if (!service || service.requestId !== request.id) throw new NotFoundException(`Service ${serviceId} not found in deal ${sequence}`);

    return this.prisma.$transaction(async (tx) => {
      const data = { ...((service.data ?? {}) as Record<string, unknown>), salePrice: salePrice.toFixed(2), costPrice: costPrice.toFixed(2) };
      await tx.requestService.update({ where: { id: serviceId }, data: { data: data as Prisma.InputJsonValue } });
      const services = await tx.requestService.findMany({ where: { requestId: request.id }, select: { data: true } });
      const totalSale = services.reduce((sum, item) => sum + Number((item.data as Record<string, unknown> | null)?.salePrice ?? 0), 0);
      const totalCost = services.reduce((sum, item) => sum + Number((item.data as Record<string, unknown> | null)?.costPrice ?? 0), 0);
      const requestSnapshot = {
        ...((request.commercialSnapshot ?? {}) as Record<string, unknown>),
        supplierPrice: totalCost,
        netSupplierCost: totalCost,
      };
      await tx.request.update({
        where: { id: request.id },
        data: {
          confirmedPrice: totalSale.toFixed(2),
          displayedPrice: totalSale.toFixed(2),
          commercialSnapshot: requestSnapshot as Prisma.InputJsonValue,
        },
      });
      if (request.convertedOrderId) {
        const order = await tx.order.findUnique({ where: { id: request.convertedOrderId }, select: { commercialSnapshot: true } });
        const snapshot = { ...((order?.commercialSnapshot ?? request.commercialSnapshot ?? {}) as Record<string, unknown>), supplierPrice: totalCost, netSupplierCost: totalCost };
        await tx.order.update({
          where: { id: request.convertedOrderId },
          data: { amount: totalSale.toFixed(2), subtotal: totalSale.toFixed(2), commercialSnapshot: snapshot as Prisma.InputJsonValue },
        });
      }
      if (actor?.id) {
        await tx.auditLog.create({
          data: {
            userId: actor.id,
            username: actor.username ?? null,
            action: "finance.deal.amounts.updated",
            resource: "RequestService",
            resourceId: serviceId,
            details: { sequence, serviceId, salePrice, costPrice },
          },
        });
      }
      return { sequence, serviceId, salePrice: salePrice.toFixed(2), costPrice: costPrice.toFixed(2) };
    });
  }

  async decisionContext() {
    const now = new Date();
    const terminal = ["REJECTED", "UNAVAILABLE", "EXPIRED", "CUSTOMER_PAYMENT_TIMEOUT", "CANCELLED_BY_CUSTOMER", "CONVERTED"];
    const [pendingApprovals, noFirstResponse, overdueRequests, waitingCustomer, waitingSupplier, awaitingConfirmation, readyForBooking, problemBookings, recentDecisions, rows] = await Promise.all([
      this.prisma.cancellationApproval.count({ where: { status: "PENDING" } }),
      this.prisma.request.count({ where: { firstContactAt: null, status: { notIn: terminal as any } } }),
      this.prisma.request.count({ where: { slaDueAt: { lt: now }, status: { notIn: terminal as any } } }),
      this.prisma.request.count({ where: { customerAcceptedAt: null, status: { in: ["PRICE_CHANGED", "CONFIRMED"] as any } } }),
      this.prisma.request.count({ where: { supplierRespondedAt: null, status: { in: ["NEW", "CHECKING"] as any } } }),
      this.prisma.booking.count({ where: { status: { in: ["SENT_TO_SUPPLIER", "AWAITING_CONFIRMATION"] as any } } }),
      this.prisma.order.count({ where: { status: "READY_FOR_BOOKING" as any } }),
      this.prisma.booking.count({ where: { status: "PROBLEM" as any } }),
      this.prisma.auditLog.findMany({
        where: { action: { in: ["requestCancellation", "approveCancellation", "rejectCancellation", "cancel", "close", "refund"] } },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, username: true, action: true, resource: true, resourceId: true, createdAt: true },
      }),
      this.loadRows(),
    ]);
    const active = rows.filter((r) => !r.isCancelledDeal);
    const negative = active.filter((r) => Number(r.grossMargin) < 0);
    const lowMargin = active.filter((r) => Number(r.grossMargin) >= 0 && Number(r.salesAmount) > 0 && Number(r.grossMargin) / Number(r.salesAmount) < 0.05);
    const missingCost = active.filter((r) => Number(r.costAmount) <= 0);
    return {
      approvals: { pending: pendingApprovals },
      combinedBookings: {
        total: rows.filter((r) => r.stage === "BOOKING").length,
        cancelled: rows.filter((r) => r.stage === "BOOKING" && r.isCancelledDeal).length,
      },
      bottlenecks: {
        noFirstResponse,
        overdueRequests,
        waitingCustomer,
        waitingSupplier,
        awaitingConfirmation,
        readyForBooking,
        problemBookings,
      },
      margin: {
        negativeCount: negative.length,
        lowMarginCount: lowMargin.length,
        missingCostCount: missingCost.length,
        negativeAmount: fixed(negative.reduce((s, r) => s + Number(r.grossMargin), 0)),
        examples: negative.slice(0, 5).map((r) => ({ sequence: r.sequence, orderCode: r.orderCode, customerName: r.customerName, salesAmount: r.salesAmount, grossMargin: r.grossMargin })),
        negativeItems: negative.map((r) => ({ sequence: r.sequence, orderCode: r.orderCode, customerName: r.customerName, manager: r.manager, managerId: r.managerId, salesAmount: r.salesAmount, costAmount: r.costAmount, grossMargin: r.grossMargin })),
        lowMarginItems: lowMargin.map((r) => ({ sequence: r.sequence, orderCode: r.orderCode, customerName: r.customerName, manager: r.manager, managerId: r.managerId, salesAmount: r.salesAmount, costAmount: r.costAmount, grossMargin: r.grossMargin })),
        missingCostItems: missingCost.map((r) => ({ sequence: r.sequence, orderCode: r.orderCode, customerName: r.customerName, manager: r.manager, managerId: r.managerId, salesAmount: r.salesAmount, costAmount: r.costAmount, grossMargin: r.grossMargin })),
      },
      recentDecisions: recentDecisions.map((d) => ({ ...d, createdAt: d.createdAt.toISOString() })),
    };
  }

  async bonusMarginsByPeriods(
    periods: Array<{ from: Date; to: Date }>,
    basis: "closed_at" | "service_completed" = "closed_at",
  ): Promise<Array<Array<{ managerId: string; manager: string; closedDeals: number; closedServices: number; marginBase: number }>>> {
    const rows = await this.loadRows();
    return periods.map(({ from, to }) => this.computeBonusMargins(rows, from, to, basis));
  }

  async bonusMarginsByManager(
    from: Date,
    to: Date,
    basis: "closed_at" | "service_completed" = "closed_at",
  ): Promise<Array<{ managerId: string; manager: string; closedDeals: number; closedServices: number; marginBase: number }>> {
    const [result] = await this.bonusMarginsByPeriods([{ from, to }], basis);
    return result ?? [];
  }

  private computeBonusMargins(
    rows: DealRow[],
    from: Date,
    to: Date,
    basis: "closed_at" | "service_completed",
  ): Array<{ managerId: string; manager: string; closedDeals: number; closedServices: number; marginBase: number }> {
    const byManager = new Map<string, { managerId: string; manager: string; closedDeals: number; closedServices: number; marginBase: number }>();
    for (const row of rows) {
      if (!row.managerId || row.isCancelledDeal) continue;
      const current = byManager.get(row.managerId) ?? {
        managerId: row.managerId,
        manager: row.manager ?? "—",
        closedDeals: 0,
        closedServices: 0,
        marginBase: 0,
      };
      if (basis === "service_completed") {
        // Сделка считается завершённой только когда завершены ВСЕ её услуги.
        // Дата завершения сделки — последняя дата окончания среди услуг.
        const dates = row.services.map((service) => service.dateTo ?? service.serviceDate);
        if (row.services.length === 0 || dates.some((date) => !date)) continue;
        const completedAt = dates.reduce((latest, date) => {
          const value = new Date(date as string);
          return value > latest ? value : latest;
        }, new Date(0));
        if (completedAt < from || completedAt >= to) continue;
        current.closedDeals += 1;
        current.closedServices += row.services.length;
        current.marginBase += row.services.reduce((sum, service) => sum + Number(service.income ?? 0), 0);
      } else {
        if (!["CLOSED", "COMPLETED", "FULFILLED"].includes(row.orderStatus ?? row.status)) continue;
        const closed = row.closedAt ? new Date(row.closedAt) : null;
        if (!closed || closed < from || closed >= to) continue;
        current.closedDeals += 1;
        current.closedServices += row.services.length || 1;
        current.marginBase += Number(row.grossMargin ?? 0);
      }
      byManager.set(row.managerId, current);
    }
    return [...byManager.values()].map((row) => ({ ...row, marginBase: Math.round(row.marginBase * 100) / 100 }));
  }

  async summary(query: DealQuery) {
    const all = await this.loadRows();
    return this.kpi(this.filter(all, query));
  }

  async supplierPerformance(query: DealQuery) {
    const rows = this.filter(await this.loadRows(), query);
    const groups = new Map<string, {
      supplierCode: string; supplierName: string; requests: number;
      salesAmount: number; clientPayments: number; orders: number;
      bookings: number; completedBookings: number;
    }>();
    for (const row of rows) {
      const code = row.primarySupplierCode ?? "UNASSIGNED";
      const group = groups.get(code) ?? {
        supplierCode: code,
        supplierName: row.supplierName ?? (code === "UNASSIGNED" ? "Без поставщика" : code),
        requests: 0,
        salesAmount: 0,
        clientPayments: 0,
        orders: 0,
        bookings: 0,
        completedBookings: 0,
      };
      group.requests++;
      if (!row.isCancelledDeal) group.salesAmount += Number(row.salesAmount);
      group.clientPayments += Number(row.clientReceived);
      if (row.orderId) group.orders++;
      group.bookings += row.bookings.length;
      group.completedBookings += row.bookings.filter((b) => b.status === "COMPLETED").length;
      groups.set(code, group);
    }
    return {
      items: [...groups.values()]
        .map((g) => ({
          ...g,
          salesAmount: fixed(g.salesAmount),
          clientPayments: fixed(g.clientPayments),
          completionRate: g.bookings > 0 ? Math.round((g.completedBookings / g.bookings) * 10000) / 100 : null,
        }))
        .sort((a, b) => Number(b.salesAmount) - Number(a.salesAmount)),
    };
  }


  async exportRows(query: DealQuery) {
    const all = await this.loadRows();
    return this.filter(all, query);
  }

  async bySequence(sequence: string) {
    const all = await this.loadRows();
    const row = all.find((item) => item.sequence === sequence || item.requestCode.toLowerCase() === sequence.toLowerCase() || item.orderCode?.toLowerCase() === sequence.toLowerCase() || item.bookingCode?.toLowerCase() === sequence.toLowerCase());
    return row ?? null;
  }

  private kpi(rows: DealRow[]) {
    const sum = (field: keyof DealRow) => rows.reduce((total, row) => total + Number(row[field] ?? 0), 0);
    // Sales KPI covers ALL deals (including REQUEST) except cancelled ones.
    // A cancellation therefore changes sales KPI, while the cancelled amount
    // remains available separately as cancelledSalesAmount.
    const activeRows = rows.filter((row) => !row.isCancelledDeal);
    const cancelledRows = rows.filter((row) => row.isCancelledDeal);
    const salesAmount = activeRows.reduce((total, row) => total + Number(row.salesAmount), 0);
    const costAmount = activeRows.reduce((total, row) => total + Number(row.costAmount), 0);
    const expectedIncome = activeRows.reduce((total, row) => total + Number(row.expectedIncome ?? 0), 0);
    const currentIncome = activeRows.reduce((total, row) => total + Number(row.currentIncome ?? 0), 0);
    const cancellationIncome = cancelledRows.reduce((total, row) => total + Number(row.cancellationIncome ?? 0), 0);
    const cancellationLoss = cancelledRows.reduce((total, row) => total + Number(row.cancellationLoss ?? 0), 0);
    const writeOffExpense = rows.reduce((total, row) => total + Number(row.writeOffExpense ?? 0), 0);
    // GMV lifecycle:
    // expected — all active deals (including unpaid requests);
    // actual   — active deals having at least one captured client payment;
    // executed — net cash received (captured payments minus refunds);
    // lost     — cancelled deal value.
    const actualRows = activeRows.filter((row) => Number(row.clientReceived) > 0);
    const actualGmv = actualRows.reduce((total, row) => total + Number(row.salesAmount), 0);
    // Cash collected on active deals only. Cash retained on cancelled deals is
    // reported separately from GMV (it is no longer active sales).
    const executedGmv = activeRows.reduce((total, row) => total + Number(row.clientReceived) - Number(row.clientRefunded), 0);
    const lostGmv = cancelledRows.reduce((total, row) => total + Number(row.cancelledSalesAmount), 0);
    const expectedGmv = salesAmount;
    const potentialGmv = Math.max(0, expectedGmv - actualGmv);
    return {
      salesAmount: fixed(salesAmount),
      expectedGmv: fixed(expectedGmv),
      actualGmv: fixed(actualGmv),
      executedGmv: fixed(executedGmv),
      lostGmv: fixed(lostGmv),
      potentialGmv: fixed(potentialGmv),
      costAmount: fixed(costAmount),
      grossMargin: fixed(salesAmount - costAmount),
      clientReceived: fixed(sum("clientReceived")),
      clientDebt: fixed(sum("clientDebt")),
      clientRefunded: fixed(sum("clientRefunded")),
      supplierPaid: fixed(sum("supplierPaid")),
      supplierDebt: fixed(sum("supplierDebt")),
      supplierRefunded: fixed(sum("supplierRefunded")),
      clientPenalty: fixed(sum("clientPenalty")),
      supplierPenalty: fixed(sum("supplierPenalty")),
      expectedIncome: fixed(expectedIncome),
      currentIncome: fixed(currentIncome),
      cancellationIncome: fixed(cancellationIncome),
      cancellationLoss: fixed(cancellationLoss),
      writeOffExpense: fixed(writeOffExpense),
      cancelledSalesAmount: fixed(cancelledRows.reduce((total, row) => total + Number(row.cancelledSalesAmount), 0)),
      lostIncome: fixed(cancelledRows.reduce((total, row) => total + Number(row.lostIncome), 0)),
      cancelledCount: cancelledRows.length,
      currency: rows[0]?.currency ?? "AZN",
      count: rows.length,
    };
  }

  private filter(rows: DealRow[], query: DealQuery): DealRow[] {
    const search = query.search?.trim().toLowerCase();
    const searchDigits = search ? digits(search) : "";
    const from = query.dateFrom ? new Date(query.dateFrom).getTime() : null;
    const to = query.dateTo ? new Date(`${query.dateTo}T23:59:59.999`).getTime() : null;
    return rows.filter((row) => {
      if (search) {
        const haystack = [
          row.sequence, row.requestCode, row.orderCode ?? "", row.bookingCode ?? "",
          row.customerName, row.customerPhone ?? "", row.customerEmail ?? "",
        ].join(" ").toLowerCase();
        const phoneMatch = searchDigits.length > 0 && digits(row.customerPhone ?? "").includes(searchDigits);
        if (!haystack.includes(search) && !(phoneMatch && searchDigits.length >= 3)) return false;
      }
      if (query.stage && row.stage !== query.stage) return false;
      if (query.status && row.status !== query.status) return false;
      if (query.cancellationReason && row.cancellationReason !== query.cancellationReason) return false;
      if (query.statusGroup === "cancelled" && !row.isCancelledDeal && !["CANCELLED", "CANCELLED_BY_CUSTOMER", "SUPPLIER_REJECTED", "REJECTED"].includes(row.status)) return false;
      if (query.scope === "my" && row.managerId !== query.viewerId) return false;
      if (query.state === "open" && ["CLOSED", "COMPLETED", "FULFILLED", "CANCELLED", "CANCELLED_BY_CUSTOMER", "SUPPLIER_REJECTED", "REJECTED", "UNAVAILABLE"].includes(row.status)) return false;
      if (query.state === "closed" && !["CLOSED", "COMPLETED", "FULFILLED"].includes(row.status)) return false;
      if (query.state === "cancelled" && !row.isCancelledDeal && !["CANCELLED", "CANCELLED_BY_CUSTOMER", "SUPPLIER_REJECTED", "REJECTED", "UNAVAILABLE"].includes(row.status)) return false;
      if (query.supplierId && row.supplierId !== query.supplierId && row.supplierCode !== query.supplierId) return false;
      if (query.country && row.trip.country !== query.country) return false;
      if (query.manager && row.manager !== query.manager) return false;
      if (query.clientPayment && row.paymentStatus !== query.clientPayment) return false;
      if (query.hasClientDebt === "1" && Number(row.clientDebt) <= 0) return false;
      if (query.supplierPayment && row.supplierPaymentStatus !== query.supplierPayment) return false;
      if (query.settlementStatus && row.settlementStatus !== query.settlementStatus) return false;
      if (query.financialStatus && row.financialStatus !== query.financialStatus) return false;
      if (query.marginRisk === "negative" && Number(row.grossMargin) >= 0) return false;
      if (query.marginRisk === "low" && !(Number(row.grossMargin) >= 0 && Number(row.salesAmount) > 0 && Number(row.grossMargin) / Number(row.salesAmount) < 0.05)) return false;
      if (query.marginRisk === "missing_cost" && Number(row.costAmount) > 0) return false;
      if (query.serviceType && row.productType !== query.serviceType) return false;
      if (from || to) {
        const value = query.dateField === "serviceDate"
          ? row.serviceDate
          : query.dateField === "financial"
            ? row.payments[0]?.date ?? row.refunds[0]?.date ?? row.createdAt
            : row.createdAt;
        if (!value) return false;
        const time = new Date(value).getTime();
        if (from != null && time < from) return false;
        if (to != null && time > to) return false;
      }
      return true;
    });
  }

  private sort(rows: DealRow[], query: DealQuery): DealRow[] {
    const direction = query.sortDirection === "asc" ? 1 : -1;
    const key = (query.sortBy ?? "createdAt") as keyof DealRow;
    return [...rows].sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * direction;
      return String(av ?? "").localeCompare(String(bv ?? "")) * direction;
    });
  }

  private async resolveOrder(sequence: string) {
    const order = await this.prisma.order.findFirst({ where: { commerceSequence: sequence }, select: { id: true } });
    if (!order) throw new NotFoundException("Deal has no order yet");
    return order;
  }

  async paymentSchedule(sequence: string) {
    const order = await this.resolveOrder(sequence);
    return this.prisma.orderPaymentSchedule.findMany({ where: { orderId: order.id }, orderBy: [{ sortOrder: "asc" }, { dueDate: "asc" }] });
  }

  async createSchedule(sequence: string, input: { stage?: string; dueDate?: string; amount?: number | string; percent?: number; condition?: string; note?: string }) {
    const order = await this.resolveOrder(sequence);
    const stage = input.stage?.trim();
    const dueDate = input.dueDate ? new Date(input.dueDate) : null;
    const amount = Number(input.amount);
    if (!stage || !dueDate || Number.isNaN(dueDate.getTime()) || !Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException("stage, dueDate and positive amount are required");
    }
    const count = await this.prisma.orderPaymentSchedule.count({ where: { orderId: order.id } });
    return this.prisma.orderPaymentSchedule.create({
      data: {
        orderId: order.id,
        stage,
        dueDate,
        amount,
        percent: input.percent == null ? null : Math.trunc(Number(input.percent)),
        condition: input.condition?.trim() || null,
        note: input.note?.trim() || null,
        sortOrder: count,
      },
    });
  }

  async updateSchedule(sequence: string, id: string, input: { status?: string; amount?: number | string; condition?: string }) {
    const order = await this.resolveOrder(sequence);
    const item = await this.prisma.orderPaymentSchedule.findFirst({ where: { id, orderId: order.id } });
    if (!item) throw new NotFoundException("Schedule item not found");
    const allowed = ["PLANNED", "DUE", "PAID", "OVERDUE", "CANCELLED"];
    if (input.status && !allowed.includes(input.status)) throw new BadRequestException("Unknown schedule status");
    return this.prisma.orderPaymentSchedule.update({
      where: { id },
      data: {
        ...(input.status ? { status: input.status } : {}),
        ...(input.amount != null ? { amount: Number(input.amount) } : {}),
        ...(input.condition !== undefined ? { condition: input.condition || null } : {}),
      },
    });
  }

  private async loadRows(): Promise<DealRow[]> {
    const requests = await this.prisma.request.findMany({ orderBy: { createdAt: "desc" }, take: 1000 });
    if (requests.length === 0) return [];
    const requestServiceRows = await this.prisma.requestService.findMany({
      where: { requestId: { in: requests.map((r) => r.id) } },
      orderBy: { position: "asc" },
      select: { id: true, requestId: true, serviceType: true, supplierCode: true, supplierName: true, title: true, data: true },
    });
    const requestServicesByRequest = new Map<string, typeof requestServiceRows>();
    for (const service of requestServiceRows) {
      const list = requestServicesByRequest.get(service.requestId) ?? [];
      list.push(service);
      requestServicesByRequest.set(service.requestId, list);
    }
    const orderIds = requests.map((r) => r.convertedOrderId).filter((id): id is string => Boolean(id));
    const orders = await this.prisma.order.findMany({ where: { OR: [{ id: { in: orderIds } }, { commerceSequence: { in: requests.map((r) => r.commerceSequence) } }] }, select: { id: true, code: true, referenceNumber: true, commerceSequence: true, status: true, amount: true, currency: true, fulfilledAt: true, closedAt: true, cancelledAt: true, returnedToRequestAt: true, cancellationReason: true, paidAmount: true, refundedAmount: true, customerId: true, createdBy: true, financialStatus: true, commercialSnapshot: true, items: { select: { id: true, title: true, type: true, serviceDate: true, amount: true, productId: true } } } });
    const orderBySequence = new Map(orders.map((order) => [order.commerceSequence, order]));
    const resolvedOrderIds = [...new Set([...orderIds, ...orders.map((o) => o.id)])];
    const orderProductIds = [...new Set(orders.flatMap((o) => o.items.map((i) => i.productId)).filter((id): id is string => Boolean(id)))];
    const [bookings, payments, refunds, payouts, obligations, settlements, customers, products, supplierWriteOffs, media, clientWriteOffs] = await Promise.all([
      this.prisma.booking.findMany({ where: { orderId: { in: resolvedOrderIds } }, select: { id: true, code: true, referenceNumber: true, orderId: true, status: true, completedAt: true, serviceDate: true, amount: true, currency: true } }),
      this.prisma.payment.findMany({ where: { orderId: { in: resolvedOrderIds } }, select: { id: true, code: true, amount: true, currency: true, status: true, paymentMethod: true, paidAt: true, createdAt: true, orderId: true } }),
      this.prisma.refund.findMany({ where: { orderId: { in: resolvedOrderIds } }, select: { id: true, code: true, amount: true, currency: true, status: true, processedAt: true, createdAt: true, orderId: true, paymentId: true } }),
      this.prisma.supplierPayout.findMany({ where: { orderId: { in: resolvedOrderIds } }, select: { id: true, code: true, amount: true, currency: true, status: true, direction: true, occurredAt: true, orderId: true, supplierCode: true, partnerId: true, method: true } }),
      this.prisma.supplierObligation.findMany({ where: { orderId: { in: resolvedOrderIds } }, select: { orderId: true, aznAmount: true, remainingAmount: true } }),
      this.prisma.orderFinancialSettlement.findMany({ where: { orderId: { in: resolvedOrderIds } }, select: { orderId: true, status: true, penaltyAmount: true, clientPenaltyAmount: true, clientPenaltyStatus: true, supplierPenaltyStatus: true, supplierPenaltyShare: true, remainingToPay: true, remainingToRefund: true, cancellationReason: true, supplierPenaltyAmount: true, cancellationResult: true, finalCustomerLiability: true } }),
      this.prisma.customer.findMany({ where: { id: { in: requests.map((r) => r.customerId).filter((id): id is string => Boolean(id)) } }, select: { id: true, firstName: true, lastName: true, companyName: true, phone: true, email: true } }),
      this.prisma.product.findMany({ where: { id: { in: requests.map((r) => r.productId).filter((id): id is string => Boolean(id)) } }, select: { id: true, title: true, type: true, partnerId: true, attributes: true } }),
      this.prisma.supplierDebtWriteOff.findMany({ where: { orderId: { in: resolvedOrderIds } }, select: { orderId: true, amount: true } }),
      orderProductIds.length ? this.prisma.productMedia.findMany({ where: { productId: { in: orderProductIds }, isPrimary: true, status: "PUBLISHED" }, select: { id: true, productId: true } }) : [],
      this.prisma.clientDebtWriteOff.findMany({ where: { orderId: { in: resolvedOrderIds } }, select: { orderId: true, amount: true } }),
    ]);
    const partnerIds = [...new Set([
      ...requests.map((r) => r.partnerId).filter((id): id is string => Boolean(id)),
      ...products.map((p) => p.partnerId).filter((id): id is string => Boolean(id)),
      ...payouts.map((p) => p.partnerId).filter((id): id is string => Boolean(id)),
    ])];
    const supplierCodes = [...new Set([
      ...payouts.map((p) => p.supplierCode),
      // CRM: manually created requests carry the supplier only as primarySupplierCode.
      ...requests.map((r) => r.primarySupplierCode),
    ].filter((code): code is string => Boolean(code)))];
    const partners = partnerIds.length > 0 || supplierCodes.length > 0
      ? await this.prisma.partner.findMany({ where: { OR: [{ id: { in: partnerIds } }, { code: { in: supplierCodes } }] }, select: { id: true, code: true, name: true } })
      : [];
    const byOrder = <T extends { orderId: string | null }>(items: T[]) => {
      const map = new Map<string, T[]>();
      for (const item of items) {
        if (!item.orderId) continue;
        const list = map.get(item.orderId) ?? [];
        list.push(item);
        map.set(item.orderId, list);
      }
      return map;
    };
    const bookingByOrder = new Map<string, (typeof bookings)[number]>();
    const terminalBooking = (status: string) => ["CANCELLED", "COMPLETED", "SUPPLIER_REJECTED"].includes(status);
    for (const booking of bookings) {
      const current = bookingByOrder.get(booking.orderId);
      // One order can have several bookings: keep the active one so a newer
      // cancelled booking cannot hide the current booking stage.
      if (!current || (terminalBooking(current.status) && !terminalBooking(booking.status))) {
        bookingByOrder.set(booking.orderId, booking);
      }
    }
    const paymentsByOrder = byOrder(payments);
    const paymentMethodById = new Map(payments.map((p) => [p.id, p.paymentMethod]));
    const refundsByOrder = byOrder(refunds);
    const payoutsByOrder = byOrder(payouts);
    const obligationsByOrder = byOrder(obligations);
    const settlementByOrder = new Map(settlements.map((s) => [s.orderId, s]));
    const customerById = new Map(customers.map((c) => [c.id, c]));
    const productById = new Map(products.map((p) => [p.id, p]));
    const partnerById = new Map(partners.map((p) => [p.id, p]));
    const mediaByProduct = new Map(media.map((m) => [m.productId, m.id]));
    const partnerByCode = new Map(partners.map((p) => [p.code, p]));
    const managerIds = [...new Set(requests.map((r) => r.assignedManagerId).filter((id): id is string => Boolean(id)))];
    const managers = managerIds.length > 0
      ? await this.prisma.user.findMany({ where: { id: { in: managerIds } }, select: { id: true, fullName: true, username: true } })
      : [];
    const managerById = new Map(managers.map((m) => [m.id, m]));

    return requests.map((request) => {
      const order = request.convertedOrderId ? orders.find((o) => o.id === request.convertedOrderId) : orderBySequence.get(request.commerceSequence);
      const booking = order ? bookingByOrder.get(order.id) : undefined;
      const bookingRows = order ? bookings.filter((b) => b.orderId === order.id) : [];
      const customer = request.customerId ? customerById.get(request.customerId) : undefined;
      const product = request.productId ? productById.get(request.productId) : undefined;
      const snapshot = (request.productSnapshot ?? {}) as Record<string, unknown>;
      const snapCustomer = (snapshot.customer ?? {}) as Record<string, unknown>;
      const snapOffer = (snapshot.offer ?? {}) as Record<string, unknown>;
      const commercial = (order?.commercialSnapshot ?? request.commercialSnapshot ?? {}) as Record<string, unknown>;
      const clientPayments = order ? paymentsByOrder.get(order.id) ?? [] : [];
      const clientRefundRows = order ? refundsByOrder.get(order.id) ?? [] : [];
      const clientRefunds = clientRefundRows.filter((r) => r.status === "PROCESSED");
      const supplierPayouts = order ? payoutsByOrder.get(order.id) ?? [] : [];
      const supplierObligations = order ? obligationsByOrder.get(order.id) ?? [] : [];
      const supplierWriteOff = supplierWriteOffs.filter((w) => w.orderId === order?.id).reduce((sum, w) => sum + money(w.amount), 0);
      const settlement = order ? settlementByOrder.get(order.id) : undefined;
      const captured = clientPayments.filter((p) => p.status === "CAPTURED" || p.status === "REFUNDED").reduce((sum, p) => sum + money(p.amount), 0);
      const refunded = clientRefunds.filter((r) => r.status !== "FAILED").reduce((sum, r) => sum + money(r.amount), 0);
      const refundedTotal = clientRefundRows.filter((r) => r.status !== "FAILED").reduce((sum, r) => sum + money(r.amount), 0);
      const supplierPaid = supplierPayouts.filter((p) => p.direction !== "INCOMING" && p.status === "CONFIRMED").reduce((sum, p) => sum + money(p.amount), 0);
      const supplierRefunded = supplierPayouts.filter((p) => p.direction === "INCOMING" && p.status === "CONFIRMED").reduce((sum, p) => sum + money(p.amount), 0);
      const sales = order ? money(order.amount) : money(request.confirmedPrice ?? request.displayedPrice);
      const fx = commercial.fx as Record<string, unknown> | undefined;
      const supplierPrice = money(commercial.supplierPrice as number | string | undefined);
      const costFromSnapshot = money((commercial.netSupplierCost as number | string | undefined) ?? (fx?.aznAmount as number | string | undefined) ?? supplierPrice);
      const productAttributes = (product?.attributes ?? {}) as Record<string, unknown>;
      const costFromProduct = money(
        (productAttributes.priceLocal as number | string | undefined)
          ?? (productAttributes.convertedPrice as number | string | undefined)
          ?? (productAttributes.startingPrice as number | string | undefined)
          ?? 0,
      );
      const obligationCost = supplierObligations.reduce((sum, o) => sum + money(o.aznAmount), 0);
      const obligationDebt = supplierObligations.reduce((sum, o) => sum + money(o.remainingAmount), 0);
      const requestServiceCost = (requestServicesByRequest.get(request.id) ?? []).reduce((sum, service) => {
        const data = (service.data ?? {}) as Record<string, unknown>;
        return sum + money(data.costPrice as string | number | null | undefined);
      }, 0);
      // A supplier obligation equal to the customer sale is a legacy/demo
      // projection (auto-created from booking amount), not a cost. Use the
      // product's supplier price in that case.
      const cost = resolveDealCost({
        sales,
        obligationCost,
        snapshotCost: costFromSnapshot || requestServiceCost,
        productCost: costFromProduct,
      });
      const returnedToRequest = order?.status === "CANCELLED" && request.status !== "CONVERTED" && !["CANCELLED_BY_CUSTOMER", "REJECTED", "UNAVAILABLE", "EXPIRED"].includes(request.status);
      const activeBooking = booking && !["CANCELLED", "COMPLETED", "SUPPLIER_REJECTED"].includes(booking.status) ? booking : null;
      // Stage is the deepest existing entity in the commerce chain. A completed
      // booking must still read as BOOKING until the deal's finances are closed.
      let stage: "REQUEST" | "ORDER" | "BOOKING" = returnedToRequest ? "REQUEST" : booking ? "BOOKING" : order ? "ORDER" : "REQUEST";
      let status: string = returnedToRequest ? request.status : booking?.status ?? order?.status ?? request.status;
      const cancelled = ["CANCELLED", "CANCELLED_BY_CUSTOMER", "SUPPLIER_REJECTED"].includes(status);
      const cancelledForDebt = order?.status === "CANCELLED" || Boolean(order?.cancelledAt && !order?.returnedToRequestAt);
      const rawSupplierDebt = cancelledForDebt
        ? Math.max(0, supplierPaid - supplierRefunded)
        // Actual supplier debt is the open obligation balance. A deal without
        // a created SupplierObligation has no supplier debt yet (e.g. booking
        // not confirmed), so it must not be projected from expected cost.
        : obligationDebt;
      const cancelledOrder = cancelled || Boolean(order?.cancelledAt);
      const activeForDebt = !cancelledOrder && stage !== "REQUEST" && order?.status !== "CLOSED";
      const supplierDebt = activeForDebt ? Math.max(0, rawSupplierDebt - supplierWriteOff) : 0;
      const clientWriteOff = clientWriteOffs.filter((w) => w.orderId === order?.id).reduce((sum, w) => sum + money(w.amount), 0);
      const clientDebt = !activeForDebt ? 0 : settlement
        ? Math.max(0, money(settlement.remainingToPay) - clientWriteOff)
        : Math.max(0, sales - captured + refundedTotal - clientWriteOff);
      const clientPenalty = ["CONFIRMED", "WITHHELD", "RECEIVED"].includes(settlement?.clientPenaltyStatus ?? "")
        ? money(settlement?.clientPenaltyAmount)
        : 0;
      const supplierPenalty = ["CONFIRMED", "WITHHELD", "RECEIVED"].includes(settlement?.supplierPenaltyStatus ?? "")
        ? money(settlement?.supplierPenaltyShare)
        : 0;
      const isCancelledDeal = cancelled || Boolean(order?.cancelledAt && !order?.returnedToRequestAt);
      const completed = ["FULFILLED", "CLOSED"].includes(order?.status ?? "") || status === "COMPLETED";
      const income = computeDealIncome({
        isCancelledDeal,
        completed,
        sales,
        cost,
        clientReceived: captured,
        clientRefunded: refunded,
        supplierPaid,
        supplierRefunded,
        clientWriteOff,
        clientPenalty: Number(clientPenalty),
        supplierPenalty: Number(supplierPenalty),
      });
      const expectedIncome = income.expectedIncome;
      const currentIncome = income.currentIncome;
      const cancelledSalesAmount = income.cancelledSalesAmount;
      const lostIncome = income.lostIncome;
      const attrs = productAttributes;
      const nights = Number(attrs.nights ?? snapOffer.nights ?? 0) || null;
      const pinnedTrip = (request.pinnedRequirements ?? {}) as Record<string, unknown>;
      const country = request.tripCountry ?? (typeof attrs.country === "string" ? attrs.country : typeof snapOffer.country === "string" ? snapOffer.country : typeof pinnedTrip.country === "string" && pinnedTrip.country ? pinnedTrip.country : null);
      const dateFrom = request.requestedServiceDate
        ? request.requestedServiceDate.toISOString()
        : typeof pinnedTrip.dateFrom === "string" ? pinnedTrip.dateFrom : null;
      const dateTo = typeof pinnedTrip.dateTo === "string"
        ? pinnedTrip.dateTo
        : dateFrom && nights ? new Date(new Date(dateFrom).getTime() + nights * 86400000).toISOString() : null;
      // The deal is completed only when both customer and supplier finances are
      // settled; it is closed when the service period has already ended.
      // Booking completion itself is a booking-level event (Booking.COMPLETED)
      // and must not be inferred from the deal's financial state.
      const tourEnded = Boolean(dateTo && (() => {
        const raw = String(dateTo);
        const end = new Date(raw.length <= 10 ? `${raw}T23:59:59` : raw);
        return !Number.isNaN(end.getTime()) && end < new Date();
      })());
      const bookingFinished = booking?.status === "COMPLETED";
      // Stage is only the deepest commercial entity reached. Completion,
      // cancellation and closure are statuses/actions, never stages.
      const clientRefundPending = clientRefundRows.filter((r) => ["REQUESTED", "APPROVED"].includes(r.status)).reduce((sum, r) => sum + money(r.amount), 0);
      const supplierRefundDue = cancelled ? Math.max(0, supplierPaid - supplierRefunded) : 0;
      const clientNetRetained = Math.max(0, captured - refunded - Number(clientPenalty));
      const supplierNetRetained = Math.max(0, supplierPaid - supplierRefunded - Number(supplierPenalty));
      const clientNetPaid = captured - refunded;
      const supplierNetPaid = supplierPaid - supplierRefunded;
      const clientPaidExactly = Math.abs(clientNetPaid - sales) <= 0.01;
      const supplierPaidExactly = cost > 0 ? Math.abs(supplierNetPaid - cost) <= 0.01 : Math.abs(supplierNetPaid) <= 0.01;
      const cancelledSettled = isCancelledDeal && clientRefundPending <= 0 && supplierRefundDue <= 0 && clientNetRetained <= 0 && supplierNetRetained <= 0
        && Number(settlement?.remainingToPay ?? 0) <= 0 && Number(settlement?.remainingToRefund ?? 0) <= 0;
      const successfulClosed = !isCancelledDeal && completed && clientPaidExactly && supplierPaidExactly && tourEnded
        && clientRefundPending <= 0 && Number(settlement?.remainingToRefund ?? 0) <= 0;
      status = isCancelledDeal
        ? (cancelledSettled ? "CANCELLED_CLOSED" : "CANCELLED")
        : (successfulClosed ? "CLOSED" : completed ? "COMPLETED" : status);
      const adults = Number(attrs.adults ?? 0) || null;
      const children = Number(attrs.children ?? 0) || null;
      const channel = request.sourceChannel ?? (commercial.priceSource === "PUBLIC" ? "Сайт (универсальный поиск)" : String(commercial.priceSource ?? "Ручное создание"));
      const itemRows = order?.items ?? [];
      const configuredServices = requestServicesByRequest.get(request.id) ?? [];
      const services = configuredServices.length > 0
        ? configuredServices.map((service) => {
            const data = (service.data ?? {}) as Record<string, unknown>;
            const lineFrom = String(data.startDate ?? data.checkIn ?? data.departureDate ?? data.travelDate ?? dateFrom ?? "") || null;
            const lineTo = String(data.endDate ?? data.checkOut ?? data.arrivalDate ?? dateTo ?? "") || null;
            const lineSale = money(data.salePrice as string | number | null | undefined);
            const lineCost = money(data.costPrice as string | number | null | undefined);
            return {
              id: service.id,
              title: service.title || service.supplierName || service.serviceType,
              type: service.serviceType,
              serviceDate: lineFrom,
              dateFrom: lineFrom,
              dateTo: lineTo,
              supplierName: service.supplierName ?? null,
              clientPrice: fixed(lineSale),
              cost: fixed(lineCost),
              income: fixed(lineSale - lineCost),
              mediaId: null,
            };
          })
        : itemRows.length > 0
        ? itemRows.map((item) => {
            const itemAmount = money(item.amount);
            const itemCost = sales > 0 ? cost * (itemAmount / sales) : 0;
            const itemDate = item.serviceDate ? item.serviceDate.toISOString() : null;
            return { id: item.id, title: item.title, type: item.type, serviceDate: itemDate, dateFrom: itemDate, dateTo: itemDate, supplierName: null, clientPrice: fixed(itemAmount), cost: fixed(itemCost), income: fixed(itemAmount - itemCost), mediaId: mediaByProduct.get(item.productId ?? "") ?? null };
          })
        : [{ id: request.id, title: String(snapshot.productTitle ?? product?.title ?? "—"), type: String(snapshot.type ?? product?.type ?? "—"), serviceDate: dateFrom, dateFrom, dateTo, supplierName: null, clientPrice: fixed(sales), cost: fixed(cost), income: fixed(expectedIncome), mediaId: null }];
      return {
        sequence: request.commerceSequence,
        requestId: request.id,
        requestCode: request.referenceNumber,
        requestType: request.requestType ?? null,
        primarySupplierCode: request.primarySupplierCode ?? null,
        orderId: order?.id ?? null,
        orderCode: order?.referenceNumber ?? null,
        bookingId: booking?.id ?? null,
        bookingCode: booking?.referenceNumber ?? null,
        bookingStatus: booking?.status ?? null,
        bookingCompletedAt: booking?.completedAt ? booking.completedAt.toISOString() : null,
        bookings: bookingRows.map((b) => ({
          id: b.id,
          code: b.referenceNumber ?? b.code,
          status: b.status,
          serviceDate: b.serviceDate ? b.serviceDate.toISOString() : null,
          completedAt: b.completedAt ? b.completedAt.toISOString() : null,
        })),
        stage,
        stageLabel: stage === "BOOKING" ? "Бронь" : stage === "ORDER" ? "Заказ" : "Заявка",
        status,
        orderStatus: order?.status ?? null,
        closedAt: dateOrNull(
          order?.closedAt
            ?? order?.fulfilledAt
            ?? (["CLOSED", "COMPLETED", "FULFILLED"].includes(order?.status ?? "") ? request.requestedServiceDate ?? request.createdAt : null),
        ),
        statusLabel: status,
        customerId: customer?.id ?? null,
        customerName: customer
          ? [customer.firstName, customer.lastName].filter(Boolean).join(" ") || customer.companyName || "—"
          : [String(snapCustomer.firstName ?? ""), String(snapCustomer.lastName ?? "")].filter(Boolean).join(" ") || "—",
        customerPhone: customer?.phone ?? (typeof snapCustomer.phone === "string" ? snapCustomer.phone : null),
        customerEmail: customer?.email ?? (typeof snapCustomer.email === "string" ? snapCustomer.email : null),
        productId: request.productId,
        productType: String(snapshot.productType ?? product?.type ?? ""),
        productTitle: String(snapshot.productTitle ?? product?.title ?? "—"),
        supplierId: product?.partnerId ?? request.partnerId ?? null,
        supplierName: partnerById.get(product?.partnerId ?? request.partnerId ?? "")?.name
          ?? (request.primarySupplierCode ? partnerByCode.get(request.primarySupplierCode)?.name : null)
          ?? null,
        supplierCode: typeof snapshot.supplierCode === "string"
          ? snapshot.supplierCode
          : typeof snapOffer.supplierCode === "string"
            ? snapOffer.supplierCode
            : partnerById.get(product?.partnerId ?? request.partnerId ?? "")?.code
              ?? partnerById.get(product?.partnerId ?? request.partnerId ?? "")?.name
              ?? request.partnerId
              ?? request.primarySupplierCode
              ?? null,
        managerId: request.assignedManagerId ?? null,
        manager: (request.assignedManagerId ? (managerById.get(request.assignedManagerId)?.fullName ?? managerById.get(request.assignedManagerId)?.username) : null) ?? order?.createdBy ?? null,
        travelerCount: request.travelerCount ?? null,
        serviceDate: dateOrNull(request.requestedServiceDate),
        createdAt: request.createdAt.toISOString(),
        salesAmount: fixed(sales),
        costAmount: fixed(cost),
        grossMargin: fixed(sales - cost),
        settlementStatus: settlement?.status ?? null,
        supplierBasePrice: fixed(money(commercial.supplierPrice as number | string | undefined) || cost),
        supplierBaseCurrency: String(commercial.supplierCurrency ?? order?.currency ?? request.confirmedCurrency ?? "AZN"),
        supplierBasePriceAzn: fixed(money(fx?.aznAmount as number | string | undefined) || cost),
        channel,
        trip: { country, dateFrom, dateTo, nights, adults, children },
        services,
        markupAmount: fixed(money(commercial.markupAmount as number | string | undefined)),
        commissionAmount: fixed(money(commercial.commissionAmount as number | string | undefined)),
        clientReceived: fixed(captured),
        clientDebt: fixed(clientDebt),
        clientRefunded: fixed(refunded),
        clientRefundPending: fixed(clientRefundPending),
        clientRefundTotal: fixed(refundedTotal),
        supplierPaid: fixed(supplierPaid),
        supplierDebt: fixed(supplierDebt),
        supplierRefunded: fixed(supplierRefunded),
        supplierRefundDue: fixed(supplierRefundDue),
        clientPenalty: fixed(Number(clientPenalty)),
        supplierPenalty: fixed(Number(supplierPenalty)),
        expectedIncome: fixed(expectedIncome),
        currentIncome: fixed(currentIncome),
        cancelledSalesAmount: fixed(cancelledSalesAmount),
        lostIncome: fixed(lostIncome),
        currency: order?.currency ?? request.confirmedCurrency ?? request.displayedCurrency ?? "AZN",
        financialStatus: settlement?.status ?? order?.financialStatus ?? (["CANCELLED_BY_CUSTOMER", "REJECTED", "UNAVAILABLE", "EXPIRED"].includes(request.status) ? "CLOSED" : "OPEN"),
        paymentStatus: clientNetPaid <= 0 ? "UNPAID" : clientNetPaid > sales + 0.01 ? "OVERPAID" : Math.abs(clientNetPaid - sales) <= 0.01 ? "PAID" : "PARTIALLY_PAID",
        supplierPaymentStatus: supplierNetPaid <= 0 ? "UNPAID" : supplierNetPaid > cost + 0.01 ? "OVERPAID" : Math.abs(supplierNetPaid - cost) <= 0.01 ? "PAID" : "PARTIALLY_PAID",
        cancellationReason: settlement?.cancellationReason ?? order?.cancellationReason ?? null,
        cancellationResult: String(settlement?.cancellationResult ?? 0),
        isCancelledDeal,
        cancellationIncome: fixed(income.cancellationIncome),
        cancellationLoss: fixed(income.cancellationLoss),
        writeOffExpense: fixed(income.writeOffExpense),
        payments: clientPayments.map((p) => ({ id: p.id, code: p.code, amount: p.amount.toString(), currency: p.currency, status: p.status, method: p.paymentMethod, date: (p.paidAt ?? p.createdAt).toISOString() })),
        refunds: clientRefundRows.map((r) => ({ id: r.id, code: r.code, amount: r.amount.toString(), currency: r.currency, status: r.status, date: (r.processedAt ?? r.createdAt).toISOString(), method: paymentMethodById.get(r.paymentId) ?? null })),
        payouts: supplierPayouts.map((p) => ({ id: p.id, code: p.code, amount: p.amount.toString(), currency: p.currency, status: p.status, direction: p.direction, method: p.method, date: p.occurredAt.toISOString(), supplierCode: p.supplierCode ?? p.partnerId ?? null, supplierName: (p.partnerId ? partnerById.get(p.partnerId)?.name : null) ?? (p.supplierCode ? partnerByCode.get(p.supplierCode)?.name : null) ?? p.supplierCode ?? p.partnerId ?? null })),
      };
    });
  }
}
