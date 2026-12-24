import { Module } from "@nestjs/common";
import { PricingModule } from "../pricing/pricing.module";
import { CatalogController } from "./catalog.controller";
import { CatalogService } from "./catalog.service";
import { CatalogAccessPolicy } from "./catalog-access.policy";
import { ProductMediaService } from "./media/product-media.service";
import { MediaProcessor } from "./media/media-processor.service";
import { S3ObjectStorageService } from "./media/storage/s3-storage.service";
import { ModerationController } from "./moderation/moderation.controller";
import { ModerationService } from "./moderation/moderation.service";
import { PartnerCatalogController } from "./partner/partner-catalog.controller";
import { AntiDisintermediationService } from "./anti-disintermediation/anti-disintermediation.service";
import { ServiceUnitsController } from "./service-units.controller";
import { ServiceUnitService } from "./service-unit.service";
import { RatePlansController } from "./rate-plans.controller";
import { RatePlanService } from "./rate-plan.service";
import { CommercialPeriodsController } from "./commercial-periods.controller";
import { CommercialPeriodService } from "./commercial-period.service";
import { CommercialRestrictionsController } from "./commercial-restrictions.controller";
import { CommercialRestrictionService } from "./commercial-restriction.service";
import { TourBuilderController, TourBuilderDictionariesController } from "./tour-builder/tour-builder.controller";
import { HotelMatchReviewController } from "./hotel/hotel-match-review.controller";
import { TourBuilderService } from "./tour-builder/tour-builder.service";
import { DictionaryModerationService } from "./moderation/dictionary-moderation.service";
import { HotelMatchingService } from "./hotel/hotel-matching.service";
import { HotelMatchReviewService } from "./hotel/hotel-match-review.service";
import { TourMatchingService } from "./tour-matching.service";

/**
 * CatalogModule — Catalog Center (Product/Category/Tariff/Availability/Media).
 * Storage абстракция (ТЗ §3): доменный сервис зависит от ObjectStorageService
 * (интерфейс), реализация — S3-compatible (S3ObjectStorageService). Для смены
 * провайдера достаточно заменить binding ниже.
 *
 * Step 1.3: CatalogAccessPolicy — единый объектный scope PARTNER для Product/Media
 * (используется CatalogService и ProductMediaService).
 *
 * Step 1.4: ModerationController/ModerationService — moderation workflow. Moderation
 * принимает решение по submission/version, а CatalogService остаётся владельцем
 * Product и выполняет разрешённые transition'ы (submit-lock/release/publish).
 *
 * Step 1.8 (clarification): PartnerCatalogController — Partner-safe read surface
 * (ACTIVE Category Schema editor-contract; НЕ internal category_schema.read).
 *
 * Step 1.8A: ServiceUnitsController/ServiceUnitService — Seller Commercial /
 * Service Unit foundation (DD-025): own-scope управление юнитами внутри Product,
 * Catalog publication authority (catalog.service_unit.publish), import identity.
 *
 * Step 1.8B: RatePlansController/RatePlanService — Tariff → canonical Rate Plan
 * foundation (DD-024/Universal Pricing): own-scope управление Rate Plans внутри
 * Product (с привязкой к ServiceUnit), category-driven basis allowlist,
 * PRICE_ON_REQUEST, soft commercial state (catalog.rate_plan.publish).
 *
 * Step 1.8C: CommercialPeriodsController/CommercialPeriodService — Period
 * Pricing & Period Availability foundation (DD-026/DD-027): annual/seasonal
 * calendar как first-class workflow (bulk), date-only inclusive ranges,
 * deterministic precedence (DATE_OVERRIDE > PERIOD > DAY_OF_WEEK > base),
 * period sellability (price ≠ availability), version-CAS + advisory lock,
 * soft lifecycle; валюта наследуется из Tariff; POR без числовых периодов.
 */
@Module({
  imports: [PricingModule],
  controllers: [CatalogController, ModerationController, PartnerCatalogController, ServiceUnitsController, RatePlansController, CommercialPeriodsController, CommercialRestrictionsController, TourBuilderController, TourBuilderDictionariesController, HotelMatchReviewController],
  providers: [
    CatalogService,
    CatalogAccessPolicy,
    ProductMediaService,
    MediaProcessor,
    ModerationService,
    DictionaryModerationService,
    AntiDisintermediationService,
    TourBuilderService,
    ServiceUnitService,
    RatePlanService,
    CommercialPeriodService,
    CommercialRestrictionService,
    { provide: "ObjectStorageService", useClass: S3ObjectStorageService },
    HotelMatchingService,
    HotelMatchReviewService,
    TourMatchingService,
  ],
  exports: [CatalogService, CatalogAccessPolicy, ProductMediaService, ServiceUnitService, RatePlanService, "ObjectStorageService"],
})
export class CatalogModule {}
