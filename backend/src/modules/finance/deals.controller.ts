import { Body, Controller, ForbiddenException, Get, Param, Patch, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import ExcelJS from "exceljs";
import { CurrentUser, RequirePermissions } from "../../security/auth/decorators";
import type { AuthedRequest } from "../../security/auth/jwt-auth.guard";
import { DealsService } from "./deals.service";
import { OwnDealsService } from "./own-deals.service";

function queryFrom(raw: Record<string, string | undefined>) {
  return {
    search: raw.search,
    stage: raw.stage,
    scope: raw.scope,
    state: raw.state,
    status: raw.status,
    statusGroup: raw.statusGroup,
    settlementStatus: raw.settlementStatus,
    cancellationReason: raw.cancellationReason,
    supplierId: raw.supplierId,
    country: raw.country,
    manager: raw.manager,
    clientPayment: raw.clientPayment,
    hasClientDebt: raw.hasClientDebt,
    supplierPayment: raw.supplierPayment,
    financialStatus: raw.financialStatus,
    marginRisk: raw.marginRisk,
    serviceType: raw.serviceType,
    dateFrom: raw.dateFrom,
    dateTo: raw.dateTo,
    dateField: (raw.dateField as "createdAt" | "serviceDate" | "financial" | undefined) ?? "createdAt",
    page: raw.page ? Number(raw.page) : 1,
    pageSize: raw.pageSize ? Number(raw.pageSize) : 20,
    sortBy: raw.sortBy,
    sortDirection: raw.sortDirection === "asc" ? ("asc" as const) : ("desc" as const),
  };
}

@Controller("finance/deals")
export class DealsController {
  constructor(private readonly deals: DealsService, private readonly ownDeals: OwnDealsService) {}

  /**
   * Query as the user may run it: a sales manager always gets scope "my"
   * (own-deals policy, enforced here, not only as a default in the UI).
   */
  private scoped(raw: Record<string, string | undefined>, user: AuthedRequest["user"]) {
    const query = { ...queryFrom(raw), viewerId: user.id };
    return this.ownDeals.restricted(user) ? { ...query, scope: "my" } : query;
  }

  /** 404 for a deal the user may not see. */
  private async visibleDeal(sequence: string, user: AuthedRequest["user"]) {
    const deal = await this.deals.bySequence(sequence);
    this.ownDeals.assertDeal(user, deal);
    return deal;
  }

  @Get()
  @RequirePermissions("finance.overview.read")
  list(@Query() query: Record<string, string | undefined>, @CurrentUser() user: AuthedRequest["user"]) {
    return this.deals.list(this.scoped(query, user));
  }

  @Patch(":sequence/services/:serviceId/amounts")
  @RequirePermissions("finance.deal.amounts.write")
  async updateServiceAmounts(
    @Param("sequence") sequence: string,
    @Param("serviceId") serviceId: string,
    @Body() body: { salePrice?: number; costPrice?: number },
    @CurrentUser() user: AuthedRequest["user"],
  ) {
    await this.visibleDeal(sequence, user);
    return this.deals.updateServiceAmounts(sequence, serviceId, body, user);
  }

  @Get("decision-context")
  @RequirePermissions("finance.overview.read")
  decisionContext(@CurrentUser() user: AuthedRequest["user"]) {
    // Company-wide decision signals: not for roles that see only their own deals.
    if (this.ownDeals.restricted(user)) throw new ForbiddenException("Not available for this role");
    return this.deals.decisionContext();
  }

  @Get("suppliers")
  @RequirePermissions("finance.overview.read")
  suppliers(@Query() query: Record<string, string | undefined>, @CurrentUser() user: AuthedRequest["user"]) {
    return this.deals.supplierPerformance(this.scoped(query, user));
  }

  @Get(":sequence/history")
  @RequirePermissions("finance.overview.read")
  async history(@Param("sequence") sequence: string, @CurrentUser() user: AuthedRequest["user"]) {
    await this.visibleDeal(sequence, user);
    return this.deals.history(sequence);
  }

  @Get("summary")
  @RequirePermissions("finance.overview.read")
  summary(@Query() query: Record<string, string | undefined>, @CurrentUser() user: AuthedRequest["user"]) {
    return this.deals.summary(this.scoped(query, user));
  }

  @Get("export")
  @RequirePermissions("finance.overview.read")
  async export(@Query() query: Record<string, string | undefined>, @Res() res: Response, @CurrentUser() user: AuthedRequest["user"]) {
    const rows = await this.deals.exportRows(this.scoped({ ...query, pageSize: "100" }, user));
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Deals");
    sheet.addRow(["Общий №", "REQ", "ORD", "BKG", "Стадия", "Клиент", "Услуга", "Тип", "Поставщик", "Туристы", "Сумма продажи", "Себестоимость", "Получено", "Долг клиента", "Возвращено", "Оплачено поставщику", "Долг поставщику", "Возврат поставщика", "Штраф клиента", "Штраф от поставщика", "Ожидаемый доход", "Текущий доход", "Валюта"]);
    for (const row of rows) {
      sheet.addRow([row.sequence, row.requestCode, row.orderCode ?? "—", row.bookingCode ?? "—", row.stageLabel, row.customerName, row.productTitle, row.productType, row.supplierCode ?? "—", row.travelerCount ?? "—", row.salesAmount, row.costAmount, row.clientReceived, row.clientDebt, row.clientRefunded, row.supplierPaid, row.supplierDebt, row.supplierRefunded, row.clientPenalty, row.supplierPenalty, row.expectedIncome, row.currentIncome, row.currency]);
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="deals.xlsx"');
    await workbook.xlsx.write(res);
    res.end();
  }

  @Get(":sequence/schedule")
  @RequirePermissions("finance.overview.read")
  async schedule(@Param("sequence") sequence: string, @CurrentUser() user: AuthedRequest["user"]) {
    await this.visibleDeal(sequence, user);
    return this.deals.paymentSchedule(sequence);
  }

  @Post(":sequence/schedule")
  @RequirePermissions("finance.settlement.manage")
  async createSchedule(@Param("sequence") sequence: string, @Body() body: { stage?: string; dueDate?: string; amount?: number | string; percent?: number; condition?: string; note?: string }, @CurrentUser() user: AuthedRequest["user"]) {
    await this.visibleDeal(sequence, user);
    return this.deals.createSchedule(sequence, body);
  }

  @Patch(":sequence/schedule/:id")
  @RequirePermissions("finance.settlement.manage")
  async updateSchedule(@Param("sequence") sequence: string, @Param("id") id: string, @Body() body: { status?: string; amount?: number | string; condition?: string }, @CurrentUser() user: AuthedRequest["user"]) {
    await this.visibleDeal(sequence, user);
    return this.deals.updateSchedule(sequence, id, body);
  }

  @Get(":sequence")
  @RequirePermissions("finance.overview.read")
  one(@Param("sequence") sequence: string, @CurrentUser() user: AuthedRequest["user"]) {
    return this.visibleDeal(sequence, user);
  }
}
