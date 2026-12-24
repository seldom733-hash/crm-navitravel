import { Module } from "@nestjs/common";
import { CommissionAccrualConsumer } from "./commission-accrual.consumer";
import { CommissionPolicyService } from "./commission-policy.service";
import { CommissionService } from "./commission.service";
import { DisputeService } from "./dispute.service";
import { FinanceController } from "./finance.controller";
import { FinanceService } from "./finance.service";
import { LedgerService } from "./ledger.service";
import { PaymentService } from "./payment.service";
import { PaymentProviderModule } from "./provider/payment-provider.module";
import { RefundService } from "./refund.service";
import { SettlementService } from "./settlement.service";
import { SupplierFxRateService } from "./supplier-fx-rate.service";
import { SupplierObligationService } from "./supplier-obligation.service";
import { SupplierPaymentService } from "./supplier-payment.service";
import { SupplierPaymentEvidenceService } from "./supplier-payment-evidence.service";
import { SupplierDebtReportService } from "./supplier-debt-report.service";
import { SupplierPaymentTermsService } from "./supplier-payment-terms.service";
import { SupplierPaymentPlanService } from "./supplier-payment-plan.service";
import { SupplierObligationConsumer } from "./supplier-obligation.consumer";
import { FinanceOverviewService } from "./finance-overview.service";
import { LedgerPostingConsumer } from "./ledger-posting.consumer";
import { OrderFinancialSettlementController } from "./order-financial-settlement.controller";
import { OrderFinancialSettlementService } from "./order-financial-settlement.service";
import { DealsController } from "./deals.controller";
import { DealsService } from "./deals.service";
import { OwnDealsService } from "./own-deals.service";
import { PaymentWebhookController } from "./payment-webhook.controller";
import { S3ObjectStorageService } from "../catalog/media/storage/s3-storage.service";
import { ManagerBonusController } from "./manager-bonus.controller";
import { ManagerBonusService } from "./manager-bonus.service";

/**
 * PHASE 2 STEP 2.10 — Finance Domain Foundation (новый bounded context, finance.*).
 * Владелец: Payment/Refund/Invoice/Commission/CommissionAccrual/Currency/
 * ExchangeRate/Tax/TaxRule/LedgerTransaction (+ future ProviderFee/Settlement/
 * Payout).
 *
 * Step 2.10 scope — foundation: master-data CRUD (Currency/ExchangeRate/Tax/
 * TaxRule). Агрегатные модели (Payment/PaymentTerms/Refund/Invoice/Commission/
 * CommissionAccrual) — схемные foundation без клиентских write-путей (создание *  — 2.12–2.14). Step 2.10A: immutable LedgerTransaction foundation (LedgerService
 *  — единственный canonical writer; публичного POST нет; read — Finance Center).
 *  Step 2.10B: ProviderFee/Settlement/Payout foundation (SettlementService —
 *  единственный canonical writer этих фактов; публичного POST нет; read-only).
 *  НЕ пишет в Order/Booking/Catalog/Availability (ADR-0001).
 */
@Module({
  imports: [PaymentProviderModule],
  controllers: [FinanceController, OrderFinancialSettlementController, DealsController, ManagerBonusController, PaymentWebhookController],
  providers: [FinanceService, LedgerService, PaymentService, RefundService, SettlementService, DisputeService, CommissionPolicyService, CommissionService, CommissionAccrualConsumer, SupplierFxRateService, SupplierObligationService, SupplierPaymentService, SupplierPaymentEvidenceService, SupplierDebtReportService, SupplierPaymentTermsService, SupplierPaymentPlanService, { provide: "ObjectStorageService", useClass: S3ObjectStorageService }, SupplierObligationConsumer, FinanceOverviewService, LedgerPostingConsumer, OrderFinancialSettlementService, DealsService, ManagerBonusService, OwnDealsService],
  /** Step 2.12E: CommissionPolicyService экспортируется для Sales/Order
   *  freeze-time read (ADR-0013 D1: read by Sales/Order at freeze boundary,
   *  READ-only cross-domain). CommissionService/Consumer — Finance-internal.
   *  UNIFIED FINANCE CENTER Phase 1: SupplierFxRateService экспортируется для
   *  Supplier/Pricing FX-интеграции (convert-then-markup, strict money-пути). */
  exports: [CommissionPolicyService, CommissionService, FinanceService, PaymentProviderModule, SupplierFxRateService],
})
export class FinanceModule {}
