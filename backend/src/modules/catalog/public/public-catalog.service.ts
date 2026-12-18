/**
 * PublicCatalogService (Phase 1 Step 1.5) — безопасный anonymous public read-контур
 * Catalog для будущей витрины TravelHub. ОТДЕЛЬНЫЙ read-contract: НЕ расширяет
 * internal RBAC (catalog.product.read и т.п.), НЕ сериализует Prisma-строки.
 *
 * Главный invariant:
 *   PUBLIC → только approved + PUBLISHED version
 *   PUBLIC ✕ DRAFT / ProductDraft N+1 / SUBMITTED / IN_REVIEW / moderation snapshot
 *   PUBLIC ✕ staged (DRAFT) media / storage keys / private S3 info
 *   PUBLIC ✕ internal Partner/CRM данные
 *
 * PUBLISHED N + ProductDraft N+1 → public всегда N до approve N+1 (draft НЕ
 * участвует в запросах/мапперах — публикация N+1 только через controlled publish).
 *
 * Media delivery (§6, FIX 1 review): Card/PDP отдают СТАБИЛЬНЫЕ public URL
 * (/api/v1/public/media/:mediaId/thumb|large) — никогда signed S3 URL. Delivery
 * layer сам решает proxy/redirect/CDN strategy (здесь — short-lived signed redirect
 * на приватный bucket при фактическом запросе файла). Moderation preview остаётся
 * на ОТДЕЛЬНОМ short-lived signed контракте (ProductMediaService.signedPreviewUrl).
 * Price (§11): Catalog-owned tariffs (min tariff = priceFrom); no price → null,
 * никогда не подставляется 0. Availability (§12): только существующие строки
 * Availability (discovery-read, не Booking).
 */
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../../../prisma/prisma.service";
import { HotelMatchingService } from "../hotel/hotel-matching.service";
import { TourMatchingService } from "../tour-matching.service";
import { applyCanonicalName } from "../hotel/hotel-identity";
import { NotFoundError, ValidationDomainError } from "../../../shared/errors";
import { SupplierPricingService } from "../../pricing/supplier-pricing.service";
import { SummerGdsFlightAddonService } from "../../supplier/summer-gds-flight-addon.service";
import { SIGNED_URL_TTL_SECONDS } from "../media/product-media.service";
import { hotelPhotoUrl } from "../hotel/hotel-photo-url";
import type { ObjectStorageService } from "../media/storage/storage.interface";
import type { AttributeDef } from "../category-schema.validation";
import {
  PUBLIC_CARD_DESCRIPTION_LIMIT,
  PUBLIC_DEFAULT_PAGE_SIZE,
  PUBLIC_MAX_PAGE_SIZE,
  PUBLIC_SORT_MODES,
  type PublicAvailabilitySummary,
  type PublicCategory,
  type PublicFilterMetadata,
  type PublicFilterOption,
  type PublicMedia,
  type PublicMediaDerivative,
  type PublicOfferSummary,
  type PublicProductCard,
  type PublicProductDetail,
  type PublicProductListQuery,
  type PublicProductListResult,
  type PublicSeller,
  type PublicStorefront,
} from "./public-catalog.types";

type PublicSortMode = (typeof PUBLIC_SORT_MODES)[number];

interface PublicMediaRow {
  id: string;
  type: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  sortOrder: number;
  isPrimary: boolean;
  caption: string | null;
  altText: string | null;
  thumbnailStorageKey: string;
  largeStorageKey: string;
}

interface PublicTariffRow {
  id: string;
  name: string;
  price: Prisma.Decimal;
  currency: string;
  validFrom: Date | null;
  validTo: Date | null;
  /** Step 1.8B: FIXED — bindable цена; PRICE_ON_REQUEST — inquiry-only (цена не выводится). */
  pricingMode: string;
  /** Base restriction-факты Tariff.restrictions (internal — НЕ сериализуются). */
  restrictions: Prisma.JsonValue | null;
  /** ACTIVE CommercialRestriction rows (internal — НЕ сериализуются). */
  commercialRestrictions?: Array<{ scope: string; type: string; commercialPeriodId: string | null; startDate: Date | null; endDate: Date | null; value: number | null }>;
  /** Step 1.8C/1.8D: ACTIVE + sellable периоды с endDate >= сегодня (priceFrom
   * policy): исключаются полностью stop-sold и полностью advance-window-периоды. */
  periods?: Array<{ id: string; startDate: Date; endDate: Date; sellable: boolean; price: Prisma.Decimal }>;
}

/** Начало сегодняшнего дня (UTC) для period priceFrom policy (не исторические цены). */
function todayStartUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Курсы поставщиков для витрины: partnerId → (sourceCurrencyIso → rate→AZN). */
type SupplierFxByPartner = Map<string, Map<string, Prisma.Decimal>>;

/**
 * Запись реестра отелей для строки выдачи: одна физическая гостиница →
 * одно фото и одно каноническое имя, независимо от поставщика.
 */
interface HotelRegistryEntry {
  imageUrl: string | null;
  canonicalName: string | null;
  /** Физический отель из реестра — нужен для сводки предложений. */
  hotelId?: string | null;
}

/** Курс offer-цены в AZN (fail-open: нет курса → исходные цена/валюта). */
interface DisplayPrice {
  amount: number;
  currency: string;
  /** Цена приведена к AZN и годится для сравнения между поставщиками. */
  comparable: boolean;
}

interface PublicProductRow {
  id: string;
  code: string;
  slug: string;
  title: string;
  description: string | null;
  type: string;
  isGds: boolean;
  isGdsHotel: boolean;
  isBlock: boolean;
  publishedAt: Date | null;
  partnerId: string | null;
  attributes: Prisma.JsonValue | null;
  version: number;
  category: { id: string; slug: string; title: string } | null;
  tariffs: PublicTariffRow[];
  media: PublicMediaRow[];
  /** Только при detail-include (PDP); card-запросы его не содержат. */
  availability?: Array<{ date: Date; slotsTotal: number; slotsBooked: number; slotsReserved: number }>;
}

@Injectable()
export class PublicCatalogService {
  private readonly logger = new Logger(PublicCatalogService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject("ObjectStorageService") private readonly storage: ObjectStorageService,
    private readonly hotelMatching?: HotelMatchingService,
    private readonly tourMatching?: TourMatchingService,
    private readonly pricing?: SupplierPricingService,
    @Optional() private readonly gdsAddon?: SummerGdsFlightAddonService,
  ) {}

  // ── Visibility predicate (§3/§16/§17) ────────────────────────────────────
  // Только approved PUBLISHED version с опубликованной датой. DRAFT/COMPLETE/
  // REVIEWED/CHANGED/ARCHIVED и ProductDraft N+1 невидимы by construction.
  // Step 1.12.1 REVIEW FIX 4: публичная видимость дополнительно зависит от
  // publication channel — Marketplace показывает только MARKETPLACE-enabled Product.

  /** Публичная видимость Product: status=PUBLISHED && publishedAt установлен. */
  static isPubliclyVisible(status: string | null | undefined, publishedAt: Date | null | undefined): boolean {
    return status === "PUBLISHED" && publishedAt !== null && publishedAt !== undefined;
  }

  /** Базовый where публичного контура Marketplace: lifecycle + MARKETPLACE channel. */
  private marketplaceWhere(): Prisma.ProductWhereInput {
    return {
      status: "PUBLISHED",
      publishedAt: { not: null },
      publicationChannels: { some: { channel: "MARKETPLACE" } },
    };
  }

  /** Базовый where публичного контура Storefront: lifecycle + STOREFRONT channel. */
  private storefrontWhere(): Prisma.ProductWhereInput {
    return {
      status: "PUBLISHED",
      publishedAt: { not: null },
      publicationChannels: { some: { channel: "PARTNER_STOREFRONT" } },
    };
  }

  /**
   * Базовый where публичного контура (legacy alias): lifecycle + хотя бы один
   * канал (product с нулём каналов публично нигде не существует).
   */
  private publicWhere(): Prisma.ProductWhereInput {
    return {
      status: "PUBLISHED",
      publishedAt: { not: null },
      publicationChannels: { some: {} },
    };
  }

  /** Общий include карточки (Card): category + tariffs + только PUBLISHED media. */
  private productInclude() {
    return {
      category: { select: { id: true, slug: true, title: true } },
      // Step 1.8B: публично ACTIVE Rate Plans (ARCHIVED скрыт — soft commercial
      // discontinuation §25) под eligible родительской цепочкой (§30/§42):
      //  - legacy product-only план (без unit) — публичен;
      //  - план на ServiceUnit — публичен только если unit PUBLISHED
      //    (DRAFT/ARCHIVED unit → план не публикуется; единый publication engine
      //    1.8A §15 — без второго lifecycle);
      //  - PRICE_ON_REQUEST виден как inquiry-only offer (price:null в маппере),
      //    но НЕ вносит цену в priceFrom/sort (Universal §9/§13 — §22 fix).
      tariffs: {
        where: {
          status: "ACTIVE",
          OR: [{ serviceUnitId: null }, { serviceUnit: { status: "PUBLISHED" } }],
        },
        select: {
          id: true,
          name: true,
          price: true,
          currency: true,
          validFrom: true,
          validTo: true,
          pricingMode: true,
          restrictions: true,
          // Step 1.8D: ACTIVE restriction rows (internal — priceFrom eligible-set
          // policy; НЕ сериализуются в публичный DTO).
          commercialRestrictions: {
            where: { status: "ACTIVE" },
            select: { scope: true, type: true, commercialPeriodId: true, startDate: true, endDate: true, value: true },
          },
          // Step 1.8C: периодные цены для priceFrom (только ACTIVE + sellable +
          // future/current — «НЕ минимальная историческая цена», Universal §35).
          periods: {
            where: { status: "ACTIVE", sellable: true, endDate: { gte: todayStartUtc() } },
            select: { id: true, startDate: true, endDate: true, sellable: true, price: true },
          },
        },
      },
      media: {
        where: { status: "PUBLISHED" },
        orderBy: { sortOrder: "asc" },
        select: {
          id: true,
          type: true,
          mimeType: true,
          width: true,
          height: true,
          sortOrder: true,
          isPrimary: true,
          caption: true,
          altText: true,
          thumbnailStorageKey: true,
          largeStorageKey: true,
        },
      },
    } satisfies Prisma.ProductInclude;
  }

  /** Общий include детали (PDP): Card + availability (только PUBLISHED media). */
  private productDetailInclude() {
    return {
      ...this.productInclude(),
      // Step 1.8B: публично ACTIVE Rate Plans под eligible unit (см. productInclude);
      // POR остаётся видим как inquiry-only (price:null), FIXED — с ценой.
      tariffs: {
        orderBy: { createdAt: "asc" },
        where: {
          status: "ACTIVE",
          OR: [{ serviceUnitId: null }, { serviceUnit: { status: "PUBLISHED" } }],
        },
        select: {
          id: true,
          name: true,
          price: true,
          currency: true,
          validFrom: true,
          validTo: true,
          pricingMode: true,
          restrictions: true,
          commercialRestrictions: {
            where: { status: "ACTIVE" },
            select: { scope: true, type: true, commercialPeriodId: true, startDate: true, endDate: true, value: true },
          },
          periods: {
            where: { status: "ACTIVE", sellable: true, endDate: { gte: todayStartUtc() } },
            select: { id: true, startDate: true, endDate: true, sellable: true, price: true },
          },
        },
      },
      availability: { orderBy: { date: "asc" }, take: 60, select: { date: true, slotsTotal: true, slotsBooked: true, slotsReserved: true } },
    } satisfies Prisma.ProductInclude;
  }

  // ── Public Product list (§8/§9/§10) ───────────────────────────────────────

  async listProducts(query: PublicProductListQuery): Promise<PublicProductListResult> {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(PUBLIC_MAX_PAGE_SIZE, Math.max(1, query.pageSize ?? PUBLIC_DEFAULT_PAGE_SIZE));
    const sort = this.assertSort(query.sort ?? "newest");

    // Category-specific attribute filters (§9): валидируются по ACTIVE Category
    // Schema категории — не один жёсткий набор фильтров для всех типов услуг.
    // Применяются СЕРВЕРНО в PostgreSQL (parameterized raw SQL, FIX 2 review).
    let attrFilters: Array<{ key: string; value: unknown; type: string }> = [];
    if (query.f && Object.keys(query.f).length > 0) {
      if (!query.category) {
        throw new ValidationDomainError("Category-specific attribute filters (f[...]) require ?category=<slug>");
      }
      attrFilters = await this.resolveAttributeFilters(query.category, query.f);
    }

    // Discovery-availability фильтр (§12): хотя бы одна строка Availability >= даты.
    let availableFrom: Date | undefined;
    if (query.available_from) {
      availableFrom = new Date(query.available_from);
      if (Number.isNaN(availableFrom.getTime())) {
        throw new ValidationDomainError(`available_from must be a valid ISO date, got "${query.available_from}"`);
      }
    }

    const include = this.productInclude();

    // Server-side matching ВСЕГО published-набора (FIX 2 review): один parameterized
    // raw SQL-запрос выполняет все фильтры (category/search/available_from/attribute
    // f[key]=value), price sort по min-тарифу (NULLS LAST) и возвращает id страницы
    // + total полного совпадения. Никакого in-memory сканирования / scan ceiling /
    // silent truncation — результат всегда корректен для dataset любого размера.
    const { ids, total } = await this.matchPublishedProductIds({
      categorySlug: query.category,
      q: query.q?.trim() || undefined,
      supplierCode: query.supplierCode?.trim().toUpperCase() || undefined,
      program: query.program?.trim() || undefined,
      availableFrom,
      attrFilters,
      geoCountry: query.geoCountry?.trim().toUpperCase() || undefined,
      geoCity: query.geoCity?.trim().toUpperCase() || undefined,
      geoResort: query.geoResort?.trim().toUpperCase() || undefined,
      excludeGds: query.excludeGds === true,
      sort,
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    // Дозагрузка полных строк страницы строго в порядке серверного matching.
    let rows: PublicProductRow[];
    if (ids.length === 0) {
      rows = [];
    } else {
      const found = await this.prisma.product.findMany({ where: { id: { in: ids } }, include });
      const byId = new Map(found.map((r) => [r.id, r] as const));
      rows = ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r)) as unknown as PublicProductRow[];
    }

    const availability = await this.availabilitySummaries(rows.map((r) => r.id));
    const sellers = await this.sellersOf(rows.map((r) => r.partnerId));
    const partnerCodes = await this.partnerCodesOf(rows.map((r) => r.partnerId));
    const fx = await this.supplierFxByPartner(rows.map((r) => r.partnerId));

    const hotelRegistry = await this.hotelRegistryMap(rows);
    const bestOffers = await this.bestOffersForRows(rows);
    const items = await Promise.all(
      rows.map((r) =>
        this.toCard(r, availability.get(r.id) ?? null, r.partnerId ? (sellers.get(r.partnerId) ?? null) : null, r.partnerId ? (partnerCodes.get(r.partnerId) ?? null) : null, fx, hotelRegistry, bestOffers.get(r.id) ?? null),
      ),
    );

    return { items, total, page, pageSize };
  }

  // ── Public Product detail (PDP, §5) ───────────────────────────────────────

  /**
   * Countries that currently have at least one published Marketplace tour or
   * accommodation. Aggregated server-side so the destinations page does not
   * have to pull the whole catalog into the browser.
   */
  async listDestinations(excludeGds = false): Promise<Array<{
    code: string;
    names: Record<string, string>;
    tours: number;
    hotels: number;
  }>> {
    const rows = await this.prisma.$queryRaw<Array<{ code: string; names: unknown; tours: number; hotels: number }>>`
      SELECT gc."code",
             gc."names",
             COUNT(DISTINCT p."id") FILTER (WHERE c."slug" = 'tours')::int AS "tours",
             COUNT(DISTINCT p."id") FILTER (WHERE c."slug" = 'accommodation')::int AS "hotels"
      FROM catalog."Product" p
      JOIN catalog."Category" c ON c."id" = p."categoryId"
      JOIN geo."GeoCountry" gc ON gc."id" = p."geoCountryId"
      WHERE p."status" = 'PUBLISHED'
        AND p."publishedAt" IS NOT NULL
        AND gc."status" = 'ACTIVE'
        AND c."slug" IN ('tours', 'accommodation')
        AND (${excludeGds} = false OR p."isGds" = false)
        AND EXISTS (
          SELECT 1 FROM catalog."ProductPublicationChannel" pc
          WHERE pc."productId" = p."id" AND pc."channel" = 'MARKETPLACE'
        )
      GROUP BY gc."code", gc."names"
      HAVING COUNT(DISTINCT p."id") FILTER (WHERE c."slug" = 'tours') > 0
          OR COUNT(DISTINCT p."id") FILTER (WHERE c."slug" = 'accommodation') > 0
      ORDER BY (COUNT(DISTINCT p."id")) DESC, gc."code" ASC
      LIMIT 250
    `;
    return rows.map((row) => ({
      code: row.code,
      names: (row.names ?? {}) as Record<string, string>,
      tours: Number(row.tours ?? 0),
      hotels: Number(row.hotels ?? 0),
    }));
  }

  async getProductDetail(slugOrId: string): Promise<PublicProductDetail> {
    // Нейтральные URL: marketplace-PDP резолвится ТОЛЬКО по PRD-коду (или id).
    // Slug-ссылки вида /products/summer-… больше не открывают страницы (404) —
    // старые slug-страницы тем самым удалены, весь публичный контур на кодах.
    const row = await this.prisma.product.findFirst({
      where: { OR: [{ id: slugOrId }, { code: slugOrId }], ...this.marketplaceWhere() },
      include: this.productDetailInclude(),
    });
    // Единый 404: anonymous не узнаёт, что Product существует как DRAFT/IN_REVIEW
    // или имеет draft N+1 (§17/§19) — lifecycle внутренний. Guard видимости — defense
    // in depth (where + явная проверка): DRAFT/ARCHIVED/без publishedAt → тот же 404.
    if (!row || !PublicCatalogService.isPubliclyVisible(row.status, row.publishedAt)) {
      throw new NotFoundError("Product not found");
    }
    const seller = row.partnerId ? ((await this.sellersOf([row.partnerId])).get(row.partnerId) ?? null) : null;
    const partnerCode = row.partnerId ? ((await this.partnerCodesOf([row.partnerId])).get(row.partnerId) ?? null) : null;
    const fx = await this.supplierFxByPartner([row.partnerId]);
    return this.toDetail(row, seller, partnerCode, fx, await this.hotelRegistryForOne(row));
  }

  // ── Public Partner Storefront (Phase 1 Step 1.12.1 §11/§12/§13) ──────────

  /** Seller-safe projection одного Partner (Step 1.11 authoritative). */
  async sellerProjectionFor(partnerId: string): Promise<PublicSeller | null> {
    return (await this.sellersOf([partnerId])).get(partnerId) ?? null;
  }

  /**
   * Public storefront по slug: ТОЛЬКО ACTIVE + entitlement ACTIVE (+ activatedAt).
   * DRAFT/INACTIVE/SUSPENDED/EXPIRED → neutral 404 (публично не существует).
   * Whitelist DTO — никаких internal полей (partnerId/CRM/User/entitlementStatus/
   * audit/storage keys). Step 1.12.2: business identity + structured contacts +
   * branding публикуются ТОЛЬКО в этом Storefront-контексте.
   */
  async getPublicStorefront(slug: string): Promise<PublicStorefront> {
    const sf = await this.prisma.partnerStorefront.findUnique({
      where: { slug },
      include: { media: { orderBy: { createdAt: "asc" } } },
    });
    // REVIEW FIX 2/4: публична только ACTIVE витрина с ACTIVE entitlement.
    // SUSPENDED/EXPIRED → нейтральный 404 (витрина скрыта, данные сохранены).
    if (!sf || sf.status !== "ACTIVE" || !sf.activatedAt || sf.entitlementStatus !== "ACTIVE") {
      throw new NotFoundError("Storefront not found");
    }
    const seller = await this.sellerProjectionFor(sf.partnerId);
    return {
      id: sf.id,
      code: sf.code,
      slug: sf.slug,
      businessName: sf.businessName,
      tagline: sf.tagline,
      description: sf.description,
      defaultLocale: sf.defaultLocale,
      countryCode: sf.countryCode,
      cityCode: sf.cityCode,
      publicPhone: sf.publicPhone,
      publicEmail: sf.publicEmail,
      websiteUrl: sf.websiteUrl,
      whatsapp: sf.whatsapp,
      socialLinks: Array.isArray(sf.socialLinks)
        ? (sf.socialLinks as unknown as Array<{ platform: string; url: string }>)
        : null,
      heroHeading: sf.heroHeading,
      heroSubheading: sf.heroSubheading,
      themePreset: sf.themePreset,
      // Стабильные public URL (delivery layer решит proxy/redirect; здесь — signed redirect).
      media: sf.media.map((m) => ({ id: m.id, kind: m.kind as "LOGO" | "HERO", url: `/api/v1/public/storefronts/${slug}/media/${m.id}` })),
      seller,
      activatedAt: sf.activatedAt.toISOString(),
    };
  }

  /**
   * Stable public delivery для Storefront media (Step 1.12.2 §6): байты только
   * при ACTIVE + entitlement ACTIVE витрине, media обязана принадлежать этой
   * витрине (no IDOR), storage keys/credentials в JSON отсутствуют. Delivery
   * strategy — short-lived signed redirect на приватный bucket.
   */
  async getPublicStorefrontMediaUrl(slug: string, mediaId: string): Promise<{ url: string; mimeType: string }> {
    const sf = await this.prisma.partnerStorefront.findUnique({ where: { slug } });
    if (!sf || sf.status !== "ACTIVE" || !sf.activatedAt || sf.entitlementStatus !== "ACTIVE") {
      throw new NotFoundError("Storefront not found");
    }
    const media = await this.prisma.storefrontMedia.findFirst({ where: { id: mediaId, storefrontId: sf.id } });
    if (!media) {
      throw new NotFoundError("Media not found");
    }
    const url = await this.storage.getSignedReadUrl(media.storageKey, SIGNED_URL_TTL_SECONDS);
    return { url, mimeType: media.mimeType };
  }

  /**
   * Только опубликованные Product КОНКРЕТНОГО Partner (storefront.partnerId).
   * Переиспользует public safe projection; server-side pagination + total по
   * полному dataset; детерминированная сортировка. Без N+1 (batch sellers/
   * availability). DRAFT/COMPLETE/REVIEWED/ARCHIVED и ProductDraft N+1/staged
   * media невидимы by construction (publicWhere + media where status PUBLISHED).
   */
  async listStorefrontProducts(
    partnerId: string,
    query: { page?: number; pageSize?: number },
  ): Promise<PublicProductListResult> {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(PUBLIC_MAX_PAGE_SIZE, Math.max(1, query.pageSize ?? PUBLIC_DEFAULT_PAGE_SIZE));
    // REVIEW FIX 4: витрина показывает только PARTNER_STOREFRONT-enabled Product.
    const where: Prisma.ProductWhereInput = { partnerId, ...this.storefrontWhere() };
    const [rows, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: this.productInclude(),
        orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);
    const typed = rows as unknown as PublicProductRow[];
    const availability = await this.availabilitySummaries(typed.map((r) => r.id));
    const sellers = await this.sellersOf(typed.map((r) => r.partnerId));
    const partnerCodes = await this.partnerCodesOf(typed.map((r) => r.partnerId));
    const fx = await this.supplierFxByPartner(typed.map((r) => r.partnerId));
    const hotelRegistry = await this.hotelRegistryMap(typed);
    const bestOffers = await this.bestOffersForRows(typed);
    const items = await Promise.all(
      typed.map((r) =>
        this.toCard(r, availability.get(r.id) ?? null, r.partnerId ? (sellers.get(r.partnerId) ?? null) : null, r.partnerId ? (partnerCodes.get(r.partnerId) ?? null) : null, fx, hotelRegistry, bestOffers.get(r.id) ?? null),
      ),
    );
    return { items, total, page, pageSize };
  }

  /**
   * PDP в контексте storefront: Product.partnerId == storefront.partnerId И
   * публично видим (Step 1.5). Чужой / DRAFT / COMPLETE / REVIEWED / ARCHIVED →
   * neutral 404 (anonymous не узнаёт о существовании).
   */
  async getStorefrontProductDetail(partnerId: string, slugOrId: string): Promise<PublicProductDetail> {
    const row = await this.prisma.product.findFirst({
      where: { OR: [{ id: slugOrId }, { slug: slugOrId }, { code: slugOrId }], partnerId, ...this.storefrontWhere() },
      include: this.productDetailInclude(),
    });
    if (!row || !PublicCatalogService.isPubliclyVisible(row.status, row.publishedAt)) {
      throw new NotFoundError("Product not found");
    }
    const seller = await this.sellerProjectionFor(partnerId);
    const partnerCode = (await this.partnerCodesOf([partnerId])).get(partnerId) ?? null;
    const fx = await this.supplierFxByPartner([row.partnerId]);
    return this.toDetail(row, seller, partnerCode, fx, await this.hotelRegistryForOne(row));
  }

  /**
   * ACTIVE storefront по slug → partnerId. DRAFT/INACTIVE/отсутствует → neutral
   * 404 (публично не существует). Используется только public-контуром; partnerId
   * наружу НЕ отдаётся.
   */
  private async resolveActiveStorefrontPartnerId(slug: string): Promise<string> {
    const sf = await this.prisma.partnerStorefront.findUnique({ where: { slug } });
    // REVIEW FIX 2: публичный контур витрины требует ACTIVE entitlement.
    if (!sf || sf.status !== "ACTIVE" || !sf.activatedAt || sf.entitlementStatus !== "ACTIVE") {
      throw new NotFoundError("Storefront not found");
    }
    return sf.partnerId;
  }

  /** Список опубликованных Product витрины по её public slug. */
  async listStorefrontProductsBySlug(
    slug: string,
    query: { page?: number; pageSize?: number },
  ): Promise<PublicProductListResult> {
    const partnerId = await this.resolveActiveStorefrontPartnerId(slug);
    return this.listStorefrontProducts(partnerId, query);
  }

  // ── Shared authoritative resolvers (Step 1.12.3 behavioral instrumentation) ──
  // Поведенческие события используют ТЕ ЖЕ public predicates, что и read-контур:
  // ACTIVE + activatedAt + entitlement ACTIVE для витрины; PUBLISHED +
  // PARTNER_STOREFRONT + partnerId для Product. Без расходящейся копии логики.

  /**
   * Лёгкий resolver публичной витрины (Step 1.12.3): canonical id + partnerId
   * только при ACTIVE + activatedAt + entitlement ACTIVE; иначе null
   * (neutral — behavioral event не создаётся).
   */
  async resolvePublicStorefrontForEvents(slug: string): Promise<{ id: string; partnerId: string } | null> {
    const sf = await this.prisma.partnerStorefront.findUnique({
      where: { slug },
      select: { id: true, partnerId: true, status: true, activatedAt: true, entitlementStatus: true },
    });
    if (!sf || sf.status !== "ACTIVE" || !sf.activatedAt || sf.entitlementStatus !== "ACTIVE") {
      return null;
    }
    return { id: sf.id, partnerId: sf.partnerId };
  }

  /**
   * Лёгкий resolver публичного Product витрины (Step 1.12.3): canonical productId
   * только при partnerId == storefront.partnerId И PUBLISHED И
   * PARTNER_STOREFRONT enabled; иначе null (neutral).
   */
  async resolvePublicStorefrontProductForEvents(slug: string, partnerId: string, productSlug: string): Promise<string | null> {
    const row = await this.prisma.product.findFirst({
      where: { OR: [{ id: productSlug }, { slug: productSlug }, { code: productSlug }], partnerId, ...this.storefrontWhere() },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /** PDP продукта витрины по slug витрины + slug/id продукта. */
  async getStorefrontProductDetailBySlug(slug: string, productSlug: string): Promise<PublicProductDetail> {
    const partnerId = await this.resolveActiveStorefrontPartnerId(slug);
    return this.getStorefrontProductDetail(partnerId, productSlug);
  }

  // ── Shared authoritative resolvers (Step 1.13B Marketplace behavioral) ──────
  // Marketplace events используют ТЕ ЖЕ public predicates, что и read-контур
  // (marketplaceWhere: PUBLISHED + publishedAt + MARKETPLACE channel) и
  // категории (ACTIVE). Без расходящейся копии public visibility логики.

  /**
   * Лёгкий resolver публичного Marketplace Product (Step 1.13B): canonical
   * productId только при PUBLISHED + publishedAt + MARKETPLACE channel;
   * иначе null (neutral — событие не создаётся).
   */
  async resolvePublicMarketplaceProductForEvents(productSlug: string): Promise<string | null> {
    const row = await this.prisma.product.findFirst({
      where: { OR: [{ id: productSlug }, { slug: productSlug }, { code: productSlug }], ...this.marketplaceWhere() },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /**
   * Лёгкий resolver публичной Marketplace категории (Step 1.13B): canonical
   * categoryId только при ACTIVE; иначе null (neutral).
   */
  async resolvePublicMarketplaceCategoryForEvents(categorySlug: string): Promise<string | null> {
    const row = await this.prisma.category.findFirst({
      where: { slug: categorySlug, status: "ACTIVE" },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  // ── Public categories (§7) ────────────────────────────────────────────────

  async listCategories(): Promise<PublicCategory[]> {
    const rows = await this.prisma.category.findMany({
      where: { status: "ACTIVE" },
      orderBy: { title: "asc" },
      select: { id: true, slug: true, title: true },
    });
    return rows.map((r) => this.toCategory(r));
  }

  async getCategory(slug: string): Promise<PublicCategory> {
    const row = await this.prisma.category.findFirst({
      where: { slug, status: "ACTIVE" },
      select: { id: true, slug: true, title: true },
    });
    if (!row) throw new NotFoundError("Category not found");
    return this.toCategory(row);
  }

  /**
   * Filter metadata категории (§7/§9): фильтры строятся из ACTIVE Category Schema
   * (только filterable атрибуты + availability конфигурация) — никаких internal
   * schema/admin полей и жёстко заданного набора для всех типов услуг.
   */
  async getCategoryFilters(slug: string): Promise<PublicFilterMetadata> {
    const category = await this.prisma.category.findFirst({
      where: { slug, status: "ACTIVE" },
      select: { id: true, slug: true, title: true },
    });
    if (!category) throw new NotFoundError("Category not found");

    const schema = await this.prisma.categorySchema.findFirst({
      where: { categoryId: category.id, status: "ACTIVE" },
      orderBy: { version: "desc" },
    });
    const defs = ((schema?.attributes ?? []) as unknown) as AttributeDef[];
    const filters: PublicFilterOption[] = defs
      .filter((d) => d.filterable)
      .map((d) => ({
        key: d.key,
        label: d.label ?? d.key,
        type: d.type,
        ...(d.options ? { options: d.options } : {}),
        ...(d.min !== undefined ? { min: d.min } : {}),
        ...(d.max !== undefined ? { max: d.max } : {}),
      }));

    const availabilityRaw = (schema?.availability ?? null) as { enabled?: boolean; dateRequired?: boolean } | null;

    return {
      category: this.toCategory(category),
      filters,
      availability: availabilityRaw ? { enabled: availabilityRaw.enabled === true, dateRequired: availabilityRaw.dateRequired === true } : null,
      sort: [...PUBLIC_SORT_MODES],
    };
  }

  // ── helpers: sort / filters / SQL matching (FIX 2) ────────────────────────

  private assertSort(sort: string): PublicSortMode {
    if (!(PUBLIC_SORT_MODES as readonly string[]).includes(sort)) {
      throw new ValidationDomainError(`Unsupported sort "${sort}"; supported: ${PUBLIC_SORT_MODES.join(", ")}`);
    }
    return sort as PublicSortMode;
  }

  /**
   * Category-specific attribute filters (§9): валидация значений по типу атрибута
   * ACTIVE Category Schema. Возвращает key/value + type для SQL-сравнения (FIX 2).
   */
  private async resolveAttributeFilters(
    categorySlug: string,
    f: Record<string, string>,
  ): Promise<Array<{ key: string; value: unknown; type: string }>> {
    const schema = await this.prisma.categorySchema.findFirst({
      where: { category: { slug: categorySlug }, status: "ACTIVE" },
      orderBy: { version: "desc" },
    });
    const defs = ((schema?.attributes ?? []) as unknown) as AttributeDef[];
    const byKey = new Map(defs.map((d) => [d.key, d]));

    return Object.entries(f).map(([key, raw]) => {
      const def = byKey.get(key);
      if (!def) throw new ValidationDomainError(`Unknown filter attribute "${key}" for category "${categorySlug}"`);
      if (!def.filterable) throw new ValidationDomainError(`Attribute "${key}" is not filterable for category "${categorySlug}"`);
      return { key, value: this.coerceFilterValue(def, raw), type: def.type };
    });
  }

  /**
   * FIX 2 review: server-side matching ВСЕГО published-набора в PostgreSQL.
   * Parameterized raw SQL (Prisma.sql) выполняет все фильтры (category / q /
   * available_from / attribute f[key]=value по типу Schema), price sort по
   * минимальному тарифу (NULLS LAST) и возвращает id страницы + total всего
   * совпадения. Без SQL injection (только bind params), без переноса business
   * ownership из Catalog, без scan ceiling — dataset любого размера корректен.
   * total вычисляется отдельным count-запросом БЕЗ LIMIT/OFFSET (страница за
   * концом не обнуляет total).
   */
  private async matchPublishedProductIds(input: {
    categorySlug?: string;
    q?: string;
    supplierCode?: string;
    program?: string;
    availableFrom?: Date;
    attrFilters: Array<{ key: string; value: unknown; type: string }>;
    geoCountry?: string;
    geoCity?: string;
    geoResort?: string;
    excludeGds?: boolean;
    sort: PublicSortMode;
    skip: number;
    take: number;
  }): Promise<{ ids: string[]; total: number }> {
    // REVIEW FIX 4: Marketplace показывает только Product, включённые в MARKETPLACE
    // канал (publication channel отделён от lifecycle).
    const conds: Prisma.Sql[] = [
      Prisma.sql`p."status" = 'PUBLISHED' AND p."publishedAt" IS NOT NULL`,
      Prisma.sql`EXISTS (SELECT 1 FROM catalog."ProductPublicationChannel" pc WHERE pc."productId" = p."id" AND pc."channel" = 'MARKETPLACE')`,
    ];
    if (input.categorySlug) {
      conds.push(Prisma.sql`c."slug" = ${input.categorySlug}`);
    }
    if (input.excludeGds) {
      conds.push(Prisma.sql`p."isGds" = false`);
    }
    if (input.q) {
      const like = `%${input.q}%`;
      conds.push(Prisma.sql`(p."title" ILIKE ${like} OR p."description" ILIKE ${like} OR p."code" ILIKE ${like})`);
    }
    // Public supplier scope (supplierCode) — filter by the supplier label stored
    // in product attributes (SUPPLIER_* / SUMMERTOUR / KOMPAS / ...). Optional so
    // existing pages without the filter keep their behavior.
    if (input.supplierCode) {
      conds.push(Prisma.sql`(p."attributes" ->> 'supplierCode') = ${input.supplierCode}`);
    }
    // Public tour program filter (program) — attributes.tourIncName (GDS-style
    // program name from the supplier sync, e.g. "Antalya 2027"). Optional.
    if (input.program) {
      conds.push(Prisma.sql`(p."attributes" ->> 'tourIncName') = ${input.program}`);
    }
    if (input.availableFrom) {
      conds.push(
        Prisma.sql`EXISTS (SELECT 1 FROM catalog."Availability" a WHERE a."productId" = p."id" AND a."date" >= ${input.availableFrom})`,
      );
    }
    // Master Geography filters (codes → ids; unknown code = empty result,
    // fail closed so a wrong code never shows foreign geography).
    if (input.geoCountry || input.geoCity || input.geoResort) {
      const [country, city, resort] = await Promise.all([
        input.geoCountry
          ? this.prisma.geoCountry.findUnique({
            where: { code: input.geoCountry },
            select: { id: true },
          })
          : null,
        input.geoCity
          ? this.prisma.geoCity.findUnique({
            where: { code: input.geoCity },
            select: { id: true },
          })
          : null,
        input.geoResort
          ? this.prisma.geoResort.findUnique({
            where: { code: input.geoResort },
            select: { id: true },
          })
          : null,
      ]);
      if (
        (input.geoCountry && !country) ||
        (input.geoCity && !city) ||
        (input.geoResort && !resort)
      ) {
        return { ids: [], total: 0 };
      }
      // Строгая семантика уровней: выбор единицы географии отбирает только
      // карточки, слинкованные ИМЕННО с ней.
      // - resort → только карточки этого курорта (чужие курорты города не
      //   попадают: выбор «Аксарай» не должен возвращать весь Стамбул);
      // - city → только карточки этого города;
      // - country → карточки страны.
      // Общая специфика тур-поставщиков (KOMPAS, SUMMERTOUR и будущие):
      // синхи линкуют карточки максимум на уровне страны — курорт/город
      // тура поставщик в оффере не сообщает. Поэтому resort/city-выбор по
      // каталогу может быть пуст; это штатный случай, закрываемый fallback
      // на живой поиск поставщиков на фронте, а не ослаблением фильтра
      // здесь. Полное решение — гео-обогащение карточек в синках
      // (отель → Master Geography), поставщико-независимо.
      // FIX: фильтры реально применяются в SQL (раньше коды резолвились,
      // но условия не добавлялись — гео-выбор молча игнорировался).
      // resort subsumes city (строгая семантика «только этот курорт»),
      // country всегда применяется поверх (AND — цепочка resort→city→country).
      if (input.geoResort && resort) {
        conds.push(Prisma.sql`p."geoResortId" = ${resort.id}`);
      } else if (input.geoCity && city) {
        conds.push(Prisma.sql`p."geoCityId" = ${city.id}`);
      }
      if (input.geoCountry && country) {
        conds.push(Prisma.sql`p."geoCountryId" = ${country.id}`);
      }
    }
    // Category-specific attribute сравнение. Для одиночного ключа PG использует
    // оператор ->> (jsonb, text) — у #>>/#> только text[] перегрузки (одиночный
    // ключ параметром → "invalid array literal"; с ::text → "operator not exists").
    for (const f of input.attrFilters) {
      if (f.type === "number" || f.type === "integer") {
        // Numeric-фильтр: regex-стража перед ::numeric — corrupt/legacy нечисловое
        // значение исключает строку, а не роняет public endpoint (500 на касте).
        conds.push(
          Prisma.sql`(p."attributes" ->> ${f.key}) ~ '^[+-]?[0-9]+(\.[0-9]+)?$' AND (p."attributes" ->> ${f.key})::numeric = ${f.value as number}`,
        );
      } else if (f.type === "boolean") {
        conds.push(Prisma.sql`(p."attributes" ->> ${f.key}) = ${f.value === true ? "true" : "false"}`);
      } else {
        conds.push(Prisma.sql`(p."attributes" ->> ${f.key}) = ${String(f.value)}`);
      }
    }
    const where = Prisma.join(conds, " AND ");

    // Базовый подзапрос: published + фильтры + min-тариф для price sort.
    // Step 1.8B §42/§43: min учитывает только ACTIVE + FIXED Rate Plans под
    // eligible unit (unit-less legacy — ок; DRAFT/ARCHIVED unit — план не публичен)
    // и исключает POR (inquiry-only, не bindable).
    const base = Prisma.sql`
      SELECT p."id", p."publishedAt", p."createdAt",
        (SELECT min(x) FROM (
          SELECT t."price" AS x FROM catalog."Tariff" t
            WHERE t."productId" = p."id" AND t."status" = 'ACTIVE' AND t."pricingMode" = 'FIXED'
              AND (t."serviceUnitId" IS NULL OR EXISTS (
                SELECT 1 FROM catalog."ServiceUnit" su
                WHERE su."id" = t."serviceUnitId" AND su."status" = 'PUBLISHED'))
          UNION ALL
          SELECT cp."price" FROM catalog."CommercialPeriod" cp
            JOIN catalog."Tariff" t2 ON t2."id" = cp."tariffId"
            WHERE t2."productId" = p."id" AND cp."status" = 'ACTIVE' AND cp."sellable" = true
              AND cp."endDate" >= date_trunc('day', now() AT TIME ZONE 'UTC')
              AND t2."status" = 'ACTIVE' AND t2."pricingMode" = 'FIXED'
              AND (t2."serviceUnitId" IS NULL OR EXISTS (
                SELECT 1 FROM catalog."ServiceUnit" su2
                WHERE su2."id" = t2."serviceUnitId" AND su2."status" = 'PUBLISHED'))
              -- Step 1.8D §9.1: период НЕ полностью stop-sold (есть хотя бы
              -- одна дата без ACTIVE DATE-scope STOP_SELL row).
              AND NOT EXISTS (
                SELECT 1 FROM generate_series(cp."startDate"::date, cp."endDate"::date, interval '1 day') d
                WHERE NOT EXISTS (
                  SELECT 1 FROM catalog."CommercialRestriction" r
                  WHERE r."tariffId" = t2."id" AND r."status" = 'ACTIVE' AND r."type" = 'STOP_SELL'
                    AND r."scope" = 'DATE' AND r."startDate" = d::date AND r."endDate" = d::date
                )
              )
              -- Step 1.8D §9.1: хотя бы одна bindable-сегодня дата (период НЕ
              -- целиком внутри advance-window; effective = PERIOD-attached
              -- ADVANCE_BOOKING иначе base advanceBookingDays).
              AND cp."endDate" >= date_trunc('day', now() AT TIME ZONE 'UTC') + (
                COALESCE(
                  (SELECT r2."value" FROM catalog."CommercialRestriction" r2
                    WHERE r2."tariffId" = t2."id" AND r2."status" = 'ACTIVE'
                      AND r2."type" = 'ADVANCE_BOOKING' AND r2."scope" = 'PERIOD'
                      AND r2."commercialPeriodId" = cp."id"),
                  COALESCE((t2."restrictions"->>'advanceBookingDays')::int, 0)
                ) * interval '1 day')
        ) AS prices) AS "minPrice"
      FROM catalog."Product" p
      LEFT JOIN catalog."Category" c ON c."id" = p."categoryId"
      WHERE ${where}
    `;

    const orderBy =
      input.sort === "newest"
        ? Prisma.sql`s."publishedAt" DESC, s."createdAt" DESC, s."id" ASC`
        : input.sort === "price_asc"
          ? Prisma.sql`s."minPrice" ASC NULLS LAST, s."publishedAt" DESC, s."id" ASC`
          : Prisma.sql`s."minPrice" DESC NULLS LAST, s."publishedAt" DESC, s."id" ASC`;

    const [pageRows, countRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT s."id" FROM (${base}) s ORDER BY ${orderBy} LIMIT ${input.take} OFFSET ${input.skip}
      `),
      this.prisma.$queryRaw<Array<{ total: number }>>(Prisma.sql`
        SELECT count(*)::int AS total FROM (${base}) s
      `),
    ]);
    return { ids: pageRows.map((r) => r.id), total: countRows[0]?.total ?? 0 };
  }

  /** Приведение значения фильтра к типу атрибута (контролируемая валидация, §10/§19). */
  private coerceFilterValue(def: AttributeDef, raw: string): Prisma.InputJsonValue {
    switch (def.type) {
      case "number":
      case "integer": {
        if (raw.trim() === "") throw new ValidationDomainError(`Invalid numeric filter value for "${def.key}": "${raw}"`);
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new ValidationDomainError(`Invalid numeric filter value for "${def.key}": "${raw}"`);
        if (def.min !== undefined && n < def.min) {
          throw new ValidationDomainError(`Filter "${def.key}" must be >= ${def.min}`);
        }
        if (def.max !== undefined && n > def.max) {
          throw new ValidationDomainError(`Filter "${def.key}" must be <= ${def.max}`);
        }
        return n;
      }
      case "boolean":
        if (raw !== "true" && raw !== "false") {
          throw new ValidationDomainError(`Invalid boolean filter value for "${def.key}": "${raw}"`);
        }
        return raw === "true";
      case "enum":
        if (def.options && !def.options.includes(raw)) {
          throw new ValidationDomainError(`Attribute "${def.key}" must be one of: ${def.options.join(", ")}`);
        }
        return raw;
      case "date":
        if (Number.isNaN(Date.parse(raw))) {
          throw new ValidationDomainError(`Invalid date filter value for "${def.key}": "${raw}"`);
        }
        return raw;
      default:
        // string / text / time / currency — строковое сравнение.
        return raw;
    }
  }

  // ── helpers: mappers / aggregates ─────────────────────────────────────────

  private toCategory(c: { id: string; slug: string; title: string }): PublicCategory {
    return { id: c.id, slug: c.slug, title: c.title };
  }

  /**
   * Стабильный public media delivery URL (FIX 1): provider-independent контракт,
   * никогда не содержит storage keys / signed S3 параметров. Delivery layer
   * решает proxy/redirect/CDN при фактическом запросе файла.
   */
  private publicMediaUrl(mediaId: string, derivative: PublicMediaDerivative): string {
    return `/api/v1/public/media/${mediaId}/${derivative}`;
  }

  private toPublicMedia(m: PublicMediaRow): PublicMedia {
    return {
      id: m.id,
      type: m.type,
      mimeType: m.mimeType,
      width: m.width,
      height: m.height,
      sortOrder: m.sortOrder,
      isPrimary: m.isPrimary,
      caption: m.caption,
      altText: m.altText,
      url: { thumb: this.publicMediaUrl(m.id, "thumb"), large: this.publicMediaUrl(m.id, "large") },
    };
  }

  /** Маппинг детали (PDP) — общий для Marketplace и Storefront-контура. */
  /**
   * Best-effort сводка предложений для PDP. Не критична для отображения товара:
   * при отсутствии реестра/матчинга или ошибке агрегации карточка остаётся
   * рабочей, а блок предложений просто не показывается.
   */
  private async bestOfferSummary(
    row: PublicProductRow,
    hotel: HotelRegistryEntry | null,
  ): Promise<PublicOfferSummary | null> {
    try {
      if (row.type === "HOTEL" && hotel?.hotelId && this.hotelMatching) {
        const s = await this.getHotelOffers(hotel.hotelId);
        if (s.offers.length === 0) return null;
        return {
          minPrice: s.minPrice == null ? null : String(s.minPrice),
          minPriceCurrency: s.minPriceCurrency,
          minPartnerCode: s.minPartnerCode,
          offersCount: s.offers.length,
          hasAlternatives: s.offers.length > 1,
          hotelId: hotel.hotelId,
        };
      }
      if (row.type === "TOUR" && this.tourMatching) {
        const s = await this.getComparableTours(row.id);
        return {
          minPrice: s.minPrice == null ? null : String(s.minPrice),
          minPriceCurrency: s.currency,
          minPartnerCode: s.minPartnerCode,
          offersCount: s.count,
          hasAlternatives: s.count > 1,
        };
      }
    } catch {
      // Enrichment: предложение может быть недоступно (нет реестра/курса).
      return null;
    }
    return null;
  }

  private async toDetail(
    row: PublicProductRow,
    seller: PublicSeller | null,
    partnerCode: string | null,
    fx: SupplierFxByPartner,
    hotel: HotelRegistryEntry | null = null,
  ): Promise<PublicProductDetail> {
    const media = row.media.map((m) => this.toPublicMedia(m));
    const availability = this.toAvailabilitySummary(row.availability ?? []);
    const price = this.minTariff(row.tariffs);
    const live = await this.liveStorefrontAmount(row);
    const shown = live
      ? { amount: live.amount, currency: live.currency }
      : price ? this.toDisplayPrice(price.amount, price.currency, row.partnerId, fx) : null;
    // Единое имя физической гостиницы из реестра (Hotel.name): поставщики
    // называют один отель по-разному, карточка показывает каноническое имя.
    const title = applyCanonicalName(row.title, hotel?.canonicalName);
    // PDP-атрибуты sync-поставщиков несут startingPrice/currency в валюте
    // поставщика (факт синка). Если витринная цена сконвертирована в AZN —
    // подменяем и их, иначе PDP показывает «Currency USD / Starting price»
    // рядом с ценой в AZN. Ключей нет (ручные товары) → не invent facts.
    const converted = !!price && price.currency.toUpperCase() !== "AZN" && shown?.currency === "AZN";
    const baseStarting = Number((row.attributes as Record<string, unknown> | null)?.startingPrice);
    const liveMultiplier = live && baseStarting > 0 ? Number(live.amount) / baseStarting : 1;
    const rawAttributes = (row.attributes ?? null) as Record<string, unknown> | null;
    const attributes =
      live && rawAttributes
        ? { ...rawAttributes, startingPrice: Number(shown!.amount), currency: live.currency, supplierBasePrice: rawAttributes.supplierBasePrice ?? rawAttributes.startingPrice }
        : converted && rawAttributes && "startingPrice" in rawAttributes && "currency" in rawAttributes
          ? { ...rawAttributes, startingPrice: Number(shown!.amount), currency: "AZN" }
          : rawAttributes;
    return {
      product: {
        id: row.id,
        code: row.code,
        slug: row.slug,
        title,
        description: row.description,
        type: row.type as PublicProductDetail["product"]["type"],
        category: row.category ? this.toCategory(row.category) : null,
        attributes,
        tariffs: row.tariffs.map((t) => {
          // §22: POR — inquiry-only offer; bindable цена не выводится (null),
          // но план видим (visibility отделён от цены/bindability).
          if (t.pricingMode === "PRICE_ON_REQUEST") {
            return {
              id: t.id,
              name: t.name,
              price: null,
              currency: null,
              validFrom: t.validFrom ? t.validFrom.toISOString() : null,
              validTo: t.validTo ? t.validTo.toISOString() : null,
              pricingMode: t.pricingMode as "FIXED" | "PRICE_ON_REQUEST",
            };
          }
          const shownTariff = this.toDisplayPrice(t.price, t.currency, row.partnerId, fx);
          const liveAmount = live
            ? (Number(shownTariff.amount) * liveMultiplier).toFixed(2)
            : shownTariff.amount;
          return {
            id: t.id,
            name: t.name,
            price: liveAmount,
            currency: live ? live.currency : shownTariff.currency,
            validFrom: t.validFrom ? t.validFrom.toISOString() : null,
            validTo: t.validTo ? t.validTo.toISOString() : null,
            pricingMode: t.pricingMode as "FIXED" | "PRICE_ON_REQUEST",
          };
        }),
        priceFrom: shown?.amount ?? null,
        currency: shown?.currency ?? null,
        pricingUnit: "unit",
        availability,
        seller,
        partnerCode,
        bestOffer: await this.bestOfferSummary(row, hotel),
        publishedAt: row.publishedAt!.toISOString(),
        version: row.version,
        hotelImage: hotel?.imageUrl ?? null,
        isGds: row.isGds === true,
        isGdsHotel: row.isGdsHotel === true,
        isBlock: row.isBlock === true,
      },
      media,
    };
  }

  /**
   * Ключ реестра отелей для строки продукта: (supplierCode, hotelKey).
   * Один и тот же supplier-native id в туре и в услуге «Отели» даёт один ключ,
   * значит одну запись catalog."Hotel" и одну фотографию.
   */
  private static hotelRefKey(attributes: unknown): string | null {
    const a = (attributes ?? {}) as Record<string, unknown>;
    const supplierCode = typeof a.supplierCode === "string" ? a.supplierCode.trim() : "";
    const hotelKey =
      typeof a.hotelKey === "string" && a.hotelKey.trim()
        ? a.hotelKey.trim()
        : typeof a.hotelExternalId === "string"
          ? a.hotelExternalId.trim()
          : "";
    if (!supplierCode || !hotelKey) return null;
    return `${supplierCode}\u0000${hotelKey}`;
  }

  /**
   * Реестр отелей одним запросом на страницу выдачи: (supplierCode, hotelKey) →
   * HotelSupplierRef → Hotel. Даёт и фото, и каноническое имя физической
   * гостиницы, поэтому один отель у разных поставщиков выглядит одинаково.
   */
  private async hotelRegistryMap(rows: PublicProductRow[]): Promise<Map<string, HotelRegistryEntry>> {
    const pairs = new Map<string, { supplierCode: string; externalKey: string }>();
    for (const row of rows) {
      const key = PublicCatalogService.hotelRefKey(row.attributes);
      if (!key) continue;
      const [supplierCode, externalKey] = key.split("\u0000");
      pairs.set(key, { supplierCode, externalKey });
    }
    const map = new Map<string, HotelRegistryEntry>();
    if (pairs.size === 0) return map;
    const refs = await this.prisma.hotelSupplierRef.findMany({
      where: { OR: [...pairs.values()].map((p) => ({ supplierCode: p.supplierCode, externalKey: p.externalKey })) },
      select: {
        supplierCode: true,
        externalKey: true,
        hotelId: true,
        hotel: { select: { name: true, photoFile: true, photoUpdatedAt: true } },
      },
    });
    for (const ref of refs) {
      map.set(`${ref.supplierCode}\u0000${ref.externalKey}`, {
        imageUrl: ref.hotel?.photoFile ? hotelPhotoUrl(ref.hotel.photoFile, ref.hotel.photoUpdatedAt) : null,
        canonicalName: ref.hotel?.name?.trim() || null,
        hotelId: ref.hotelId,
      });
    }
    const missing = [...pairs.values()].filter((p) => !map.has(`${p.supplierCode}\u0000${p.externalKey}`));
    if (missing.length > 0) {
      const photos = await this.prisma.hotelPhotoRef.findMany({
        where: { OR: missing.map((p) => ({ supplierCode: p.supplierCode, externalKey: p.externalKey })) },
        select: { supplierCode: true, externalKey: true, photoFile: true, photoUpdatedAt: true, canonicalName: true },
      });
      for (const photo of photos) {
        map.set(`${photo.supplierCode}\u0000${photo.externalKey}`, {
          imageUrl: hotelPhotoUrl(photo.photoFile, photo.photoUpdatedAt),
          canonicalName: photo.canonicalName?.trim() || null,
        });
      }
    }
    return map;
  }

  /** Запись реестра для одной строки (PDP) — без построения карты всей страницы. */
  private async hotelRegistryForOne(row: PublicProductRow): Promise<HotelRegistryEntry | null> {
    const key = PublicCatalogService.hotelRefKey(row.attributes);
    if (!key) return null;
    const [supplierCode, externalKey] = key.split("\u0000");
    const ref = await this.prisma.hotelSupplierRef.findUnique({
      where: { supplierCode_externalKey: { supplierCode, externalKey } },
      select: { hotelId: true, hotel: { select: { name: true, photoFile: true, photoUpdatedAt: true } } },
    });
    if (!ref?.hotel) {
      const photo = await this.prisma.hotelPhotoRef.findUnique({
        where: { supplierCode_externalKey: { supplierCode, externalKey } },
        select: { photoFile: true, photoUpdatedAt: true, canonicalName: true },
      });
      if (!photo) return null;
      return {
        imageUrl: hotelPhotoUrl(photo.photoFile, photo.photoUpdatedAt),
        canonicalName: photo.canonicalName?.trim() || null,
      };
    }
    return {
      imageUrl: ref.hotel.photoFile ? hotelPhotoUrl(ref.hotel.photoFile, ref.hotel.photoUpdatedAt) : null,
      canonicalName: ref.hotel.name?.trim() || null,
      hotelId: ref.hotelId,
    };
  }

  /** Live storefront price from the preserved supplier base + active markup. */
  private async liveStorefrontAmount(row: PublicProductRow): Promise<{ amount: string; currency: string } | null> {
    if (!this.pricing) return null;
    const attrs = (row.attributes ?? {}) as Record<string, unknown>;
    const supplierCode = typeof attrs.supplierCode === "string" ? attrs.supplierCode : null;
    const base = Number(attrs.supplierBasePrice ?? attrs.startingPrice ?? attrs.convertedPrice);
    if (!supplierCode || !Number.isFinite(base) || base <= 0) return null;
    const serviceType = row.type === "HOTEL" ? "hotels" : row.type === "FLIGHT" ? "flights" : row.type === "TOUR" ? "tours" : String(row.type).toLowerCase();
    try {
      const resolution = await this.pricing.resolveSafe(supplierCode, serviceType);
      const currency = String(attrs.supplierBaseCurrency ?? attrs.currency ?? "AZN");
      const fx = await this.pricing.resolveFxSafe(supplierCode, currency);
      const { pricing } = this.pricing.applyWithFx(resolution, base, currency, fx);
      let publicAmount = Number(pricing.publicPrice);
      // GDS cards whose last sync ran without AZAL: add the flight at read
      // time. New syncs write flightAddonAmount, so they are not double-counted.
      if (
        supplierCode === "SUMMERTOUR" &&
        !attrs.flightAddonAmount &&
        (String(attrs.tourIncValue) === "256" || String(attrs.tourIncValue) === "238")
      ) {
        const dates = Array.isArray(attrs.availableDates) ? attrs.availableDates : [];
        const departureDate =
          (typeof attrs.priceDate === "string" ? attrs.priceDate : null) ??
          (typeof dates[0] === "string" ? dates[0] : null);
        const nightsValue = Number(attrs.priceNights ?? attrs.nights ?? 0);
        const addon = await this.gdsAddon?.addonFor(
          String(attrs.tourIncValue),
          departureDate,
          nightsValue,
          { adults: Math.max(1, Number(attrs.priceAdults) || 2) },
        );
        if (addon != null) publicAmount += addon;
      }
      return { amount: publicAmount.toFixed(2), currency: pricing.supplierCurrency };
    } catch {
      return null;
    }
  }

  private async toCard(
    row: PublicProductRow,
    availability: PublicAvailabilitySummary | null,
    seller: PublicSeller | null,
    partnerCode: string | null,
    fx: SupplierFxByPartner,
    hotelRegistry?: Map<string, HotelRegistryEntry>,
    bestOffer?: PublicOfferSummary | null,
  ): Promise<PublicProductCard> {
    const primary = row.media.find((m) => m.isPrimary) ?? row.media[0] ?? null;
    const primaryImage = primary
      ? { id: primary.id, thumbUrl: this.publicMediaUrl(primary.id, "thumb"), largeUrl: this.publicMediaUrl(primary.id, "large") }
      : null;
    const price = this.minTariff(row.tariffs);
    const live = await this.liveStorefrontAmount(row);
    const rawShown = live
      ? { amount: Number(live.amount), currency: live.currency }
      : price ? this.toDisplayPrice(price.amount, price.currency, row.partnerId, fx) : null;
    const shown = rawShown
      ? { amount: String(rawShown.amount), currency: String(rawShown.currency) }
      : null;
    const key = PublicCatalogService.hotelRefKey(row.attributes);
    const registryEntry = key && hotelRegistry ? hotelRegistry.get(key) : undefined;
    // Каноническое имя физической гостиницы — то же, что в PDP и саджесте.
    const title = applyCanonicalName(row.title, registryEntry?.canonicalName);
    // Extract headline departure date and nights from the selected
    // nearest-date/min-nights tariff, with attributes as a fallback.
    const attrs = (row.attributes ?? {}) as Record<string, unknown>;
    const availableDates = Array.isArray(attrs.availableDates)
      ? (attrs.availableDates as unknown[]).filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d)).sort()
      : [];
    const availableNights = Array.isArray(attrs.availableNights)
      ? (attrs.availableNights as unknown[]).map(Number).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b)
      : [];
    const headlineDepartureDate = price?.validFrom
      ? price.validFrom.toISOString().slice(0, 10)
      : typeof attrs.priceDate === "string"
        ? attrs.priceDate
        : availableDates[0] ?? null;
    let headlineNights: number | null = null;
    if (price?.name) {
      const nightsMatch = price.name.match(/(\d+)\s*nights?/i);
      if (nightsMatch) headlineNights = parseInt(nightsMatch[1], 10);
    }
    if (headlineNights === null && Number.isFinite(Number(attrs.priceNights)) && Number(attrs.priceNights) > 0) {
      headlineNights = Number(attrs.priceNights);
    }
    if (headlineNights === null && availableNights.length > 0) {
      headlineNights = availableNights[0];
    }
    return {
      id: row.id,
      code: row.code,
      slug: row.slug,
      title,
      shortDescription: this.shorten(row.description),
      type: row.type as PublicProductCard["type"],
      category: row.category ? this.toCategory(row.category) : null,
      primaryImage,
      priceFrom: shown?.amount ?? null,
      currency: shown?.currency ?? null,
      pricingUnit: "unit",
      headlineDepartureDate,
      headlineNights,
      // Табличный вывод туров: ключевые поля из атрибутов синков
      // (поставщико-независимо: attrs пишут KOMPAS-, SUMMERTOUR- и будущие
      // синки по общему контракту).
      room: (row.attributes as any)?.rooms?.[0] ?? (row.attributes as any)?.room ?? null,
      meal: (row.attributes as any)?.meals?.[0] ?? (row.attributes as any)?.meal ?? null,
      hotelImage: registryEntry?.imageUrl ?? null,
      isGds: row.isGds === true,
      isGdsHotel: row.isGdsHotel === true,
      isBlock: row.isBlock === true,
      supplierCode: (row.attributes as any)?.supplierCode ?? null,
      partnerCode,
      availabilitySummary: availability,
      seller,
      bestOffer: bestOffer ?? null,
      publishedAt: row.publishedAt!.toISOString(),
    };
  }

  /**
   * Минимальный публичный тариф (priceFrom §11/§43 + 1.8C §42 + 1.8D §9.1):
   * min по bindable-today eligible-set:
   *  1. base FIXED price — всегда candidate (bindable на будущих датах за
   *     пределами конечного advance-window);
   *  2. period price π — candidate iff π.sellable И π.endDate >= сегодня И
   *     НЕ полностью stop-sold (каждая дата диапазона покрыта ACTIVE
   *     DATE-scope STOP_SELL row) И имеет хотя бы одну bindable-сегодня дату
   *     (π.endDate >= сегодня + effectiveAdvance, где effectiveAdvance =
   *     PERIOD-attached ADVANCE_BOOKING иначе base advanceBookingDays).
   * Нет bindable цен → null (не 0, не fallback на POR/stop-sell).
   * Прошлые периоды не снижают priceFrom (Universal §35); search-horizon —
   * Marketplace (позже). DATE-scope ADVANCE_BOOKING granularity — вне priceFrom
   * policy (documented: per-date granularity ниже «from N»).
   */
  private minTariff(tariffs: PublicTariffRow[]): { amount: Prisma.Decimal; currency: string; validFrom: Date | null; name: string } | null {
    const candidates: Array<{ price: Prisma.Decimal; currency: string; validFrom: Date | null; name: string }> = [];
    const today = todayStartUtc().getTime();
    const DAY_MS = 86_400_000;
    for (const t of tariffs) {
      if (t.pricingMode === "FIXED") candidates.push({ price: t.price, currency: t.currency, validFrom: t.validFrom ?? null, name: t.name });
      const base = (t.restrictions ?? null) as { advanceBookingDays?: unknown } | null;
      const baseAdv = typeof base?.advanceBookingDays === "number" && Number.isInteger(base.advanceBookingDays) ? base.advanceBookingDays : 0;
      const dateStopSet = new Set<number>(
        (t.commercialRestrictions ?? [])
          .filter((r) => r.scope === "DATE" && r.type === "STOP_SELL" && r.startDate)
          .map((r) => r.startDate!.getTime()),
      );
      for (const p of t.periods ?? []) {
        const attachedAdv =
          (t.commercialRestrictions ?? []).find(
            (r) => r.scope === "PERIOD" && r.type === "ADVANCE_BOOKING" && r.commercialPeriodId === p.id,
          )?.value ?? null;
        const adv = attachedAdv !== null && attachedAdv !== undefined ? attachedAdv : baseAdv;
        if (!p.sellable) continue; // (1.8C: уже отфильтровано в include, defensive)
        if (p.endDate.getTime() < today) continue; // прошлое — не candidate (§35)
        if (adv > 0 && p.endDate.getTime() < today + adv * DAY_MS) continue; // весь период в advance-window
        // Полностью stop-sold диапазон → не candidate (рекламировать нечего).
        let fullyStopped = true;
        for (let d = p.startDate.getTime(); d <= p.endDate.getTime(); d += DAY_MS) {
          if (!dateStopSet.has(d)) {
            fullyStopped = false;
            break;
          }
        }
        if (fullyStopped) continue;
        candidates.push({ price: p.price, currency: t.currency, validFrom: t.validFrom ?? null, name: t.name });
      }
    }
    if (candidates.length === 0) return null;
    let best = candidates[0];
    for (const c of candidates) {
      if (c.price.lessThan(best.price)) best = c;
    }
    return { amount: best.price, currency: best.currency, validFrom: best.validFrom, name: best.name };
  }

  /**
   * Курсы поставщиков для витрины: partnerId → (sourceCurrency → rate→AZN).
   * Один batch на страницу (партнёры + строки курсов), без N+1. Пусто/ошибка →
   * пустая карта (fail-open: цены показываются в исходной валюте).
   */
  /**
   * Батчевая сводка предложений для карточек списка: ОДИН SQL на всю страницу
   * вместо N+1 вызовов getHotelOffers/getComparableTours. Отели-grouping по
   * каноническому Hotel.id; туры дополнительно ограничены датой/ночами/взрослыми
   * из карточки, чтобы не показывать цену другой поездки.
   */
  private async bestOffersForRows(
    rows: PublicProductRow[],
  ): Promise<Map<string, PublicOfferSummary>> {
    const result = new Map<string, PublicOfferSummary>();
    if (rows.length === 0) return result;

    try {
      const offers = await this.prisma.$queryRaw<Array<{
        cardId: string;
        partnerId: string | null;
        price: Prisma.Decimal;
        currency: string;
      }>>(Prisma.sql`
        WITH ids AS (SELECT unnest(${rows.map((r) => r.id)}::text[]) AS id),
        cards AS (
          SELECT ids.id AS "cardId", lower(p."type"::text) AS service,
                 r."hotelId" AS "hotelId",
                 p."attributes"->>'priceDate' AS "priceDate",
                 p."attributes"->>'priceNights' AS "priceNights",
                 p."attributes"->>'priceAdults' AS "priceAdults"
          FROM ids
          JOIN catalog."Product" p ON p."id" = ids.id
          LEFT JOIN catalog."HotelSupplierRef" r
            ON r."supplierCode" = p."attributes"->>'supplierCode'
           AND r."externalKey"  = p."attributes"->>'hotelKey'
          WHERE p."status" = 'PUBLISHED' AND p."type" IN ('TOUR','HOTEL')
        )
        -- Один проход по продуктам (14k), а не N проходов по каждой карточке:
        -- раньше было cards × Product × refs = 743k строк и ~23 секунды.
        candidates AS MATERIALIZED (
          SELECT r2."hotelId" AS "hotelId", o."partnerId" AS "partnerId",
                 (o."attributes"->>'startingPrice')::numeric AS price,
                 coalesce(o."attributes"->>'currency','AZN') AS currency,
                 o."attributes"->>'priceDate' AS "priceDate",
                 o."attributes"->>'priceNights' AS "priceNights",
                 o."attributes"->>'priceAdults' AS "priceAdults"
          FROM catalog."Product" o
          JOIN catalog."HotelSupplierRef" r2
            ON r2."supplierCode" = o."attributes"->>'supplierCode'
           AND r2."externalKey"  = o."attributes"->>'hotelKey'
          WHERE o."status" = 'PUBLISHED' AND o."type" IN ('TOUR','HOTEL')
            -- Только отели текущей страницы: иначе 14k кандидатов × 50 карт.
            AND r2."hotelId" IN (SELECT "hotelId" FROM cards)
            AND o."attributes"->>'startingPrice' ~ '^[0-9]+(\\.[0-9]+)?$'
            AND (o."attributes"->>'startingPrice')::numeric > 0
        )
        SELECT c."cardId" AS "cardId", cp."partnerId" AS "partnerId",
               cp.price AS price, cp.currency AS currency
        FROM cards c
        JOIN candidates cp ON cp."hotelId" = c."hotelId"
        WHERE c.service = 'hotel' OR (
               coalesce(cp."priceDate",'')  = coalesce(c."priceDate",'')
           AND coalesce(cp."priceNights",'') = coalesce(c."priceNights",'')
           AND coalesce(cp."priceAdults",'') = coalesce(c."priceAdults",'')
             )
      `);

      if (offers.length === 0) return result;
      const partnerIds = [...new Set(offers.map((o) => o.partnerId).filter((id): id is string => !!id))];
      const [fx, partners] = await Promise.all([
        this.supplierFxByPartner(partnerIds),
        partnerIds.length
          ? this.prisma.partner.findMany({ where: { id: { in: partnerIds } }, select: { id: true, code: true } })
          : Promise.resolve([]),
      ]);
      const codeById = new Map(partners.map((p) => [p.id, p.code] as const));

      const byCard = new Map<string, typeof offers>();
      for (const offer of offers) {
        const list = byCard.get(offer.cardId) ?? [];
        list.push(offer);
        byCard.set(offer.cardId, list);
      }
      for (const row of rows) {
        const list = byCard.get(row.id) ?? [];
        const priced = list.map((o) => ({
          price: this.toComparablePrice(Number(o.price), o.currency, o.partnerId, fx),
          partnerCode: o.partnerId ? (codeById.get(o.partnerId) ?? null) : null,
        }));
        const currencies = new Set(priced.map((p) => p.price.currency.toUpperCase()));
        if (currencies.size !== 1) {
          result.set(row.id, { minPrice: null, minPriceCurrency: "AZN", minPartnerCode: null, offersCount: list.length, hasAlternatives: list.length > 1 });
          continue;
        }
        let best = priced[0];
        for (const item of priced) if (item.price.amount < best.price.amount) best = item;
        result.set(row.id, {
          minPrice: best.price.amount.toFixed(2),
          minPriceCurrency: best.price.currency,
          minPartnerCode: best.partnerCode,
          offersCount: list.length,
          hasAlternatives: list.length > 1,
        });
      }
    } catch (error) {
      // Enrichment списка: при ошибке БД карточки остаются рабочими, но сбой
      // не должен быть невидимым — логируем без PII и без supplier payload.
      this.logger.warn(`bestOffer batch failed: ${(error as Error).message}`);
    }
    return result;
  }

  private async supplierFxByPartner(partnerIds: Array<string | null>): Promise<SupplierFxByPartner> {
    const empty: SupplierFxByPartner = new Map();
    const distinct = [...new Set(partnerIds.filter((id): id is string => !!id))];
    if (distinct.length === 0) return empty;
    try {
      const partners = await this.prisma.partner.findMany({
        where: { id: { in: distinct } },
        select: { id: true, code: true },
      });
      const codeById = new Map(partners.map((p) => [p.id, p.code] as const));
      const codes = [...new Set([...codeById.values()])];
      if (codes.length === 0) return empty;
      const rates = await this.prisma.supplierFxRate.findMany({
        where: { supplierCode: { in: codes }, targetCurrencyIso: "AZN" },
        select: { supplierCode: true, sourceCurrencyIso: true, rate: true },
      });
      const byCode = new Map<string, Map<string, Prisma.Decimal>>();
      for (const r of rates) {
        const cur = r.sourceCurrencyIso.toUpperCase();
        if (cur === "AZN") continue;
        let per = byCode.get(r.supplierCode);
        if (!per) {
          per = new Map();
          byCode.set(r.supplierCode, per);
        }
        per.set(cur, r.rate);
      }
      const out: SupplierFxByPartner = new Map();
      for (const [id, code] of codeById) {
        const per = byCode.get(code);
        if (per) out.set(id, per);
      }
      return out;
    } catch {
      return empty;
    }
  }

  /**
   * Витринная цена в управляющей валюте (AZN): тариф sync-поставщика в USD/EUR
   * умножается на курс ПОСТАВЩИКА из «Курсов поставщиков» (x + y*курс — здесь
   * одна нога). AZN / нет партнёра / нет курса → исходная цена без изменений
   * (fail-open browse; коммерческие пути gated отдельно).
   */
  private toDisplayPrice(
    price: Prisma.Decimal,
    currency: string,
    partnerId: string | null,
    fx: SupplierFxByPartner,
  ): { amount: string; currency: string } {
    const cur = (currency ?? "").toUpperCase();
    if (!partnerId || cur === "" || cur === "AZN") return { amount: this.money(price), currency };
    const rate = fx.get(partnerId)?.get(cur);
    if (!rate) return { amount: this.money(price), currency };
    return { amount: this.money(price.mul(rate)), currency: "AZN" };
  }

  /** Детерминированное денежное представление (Decimal(12,2) → "100.00"). */
  private money(price: Prisma.Decimal): string {
    return price.toFixed(2);
  }

  /** Детерминированное усечение description для карточки (§4). */
  private shorten(description: string | null): string | null {
    if (!description) return null;
    if (description.length <= PUBLIC_CARD_DESCRIPTION_LIMIT) return description;
    return description.slice(0, PUBLIC_CARD_DESCRIPTION_LIMIT - 1).trimEnd() + "…";
  }

  private toAvailabilitySummary(rows: Array<{ date: Date; slotsTotal: number; slotsBooked: number; slotsReserved: number }>): PublicAvailabilitySummary | null {
    if (rows.length === 0) return null;
    return {
      availableFrom: rows[0].date.toISOString(),
      datesCount: rows.length,
      totalSlots: rows.reduce((s, r) => s + r.slotsTotal, 0),
      totalBooked: rows.reduce((s, r) => s + r.slotsBooked, 0),
      totalReserved: rows.reduce((s, r) => s + r.slotsReserved, 0),
    };
  }

  /** Batch availability сводок для страницы списка (без N+1 на продукт). */
  private async availabilitySummaries(productIds: string[]): Promise<Map<string, PublicAvailabilitySummary>> {
    if (productIds.length === 0) return new Map();
    const rows = await this.prisma.availability.groupBy({
      by: ["productId"],
      where: { productId: { in: productIds } },
      _min: { date: true },
      _count: { _all: true },
      _sum: { slotsTotal: true, slotsBooked: true, slotsReserved: true },
    });
    return new Map(
      rows.map((r) => [
        r.productId,
        {
          availableFrom: r._min.date ? r._min.date.toISOString() : null,
          datesCount: r._count._all,
          totalSlots: r._sum.slotsTotal ?? 0,
          totalBooked: r._sum.slotsBooked ?? 0,
          totalReserved: r._sum.slotsReserved ?? 0,
        },
      ]),
    );
  }

  /**
   * Batch public seller projection (Phase 1 Step 1.11 §8) — из PublicSellerProfile
   * (Catalog-owned), НЕ из crm.Partner. Профиль HIDDEN/отсутствует → null (идентичность
   * не показывается). ANONYMOUS → generic label (displayName=null, фронтенд локализует).
   */
  /**
   * CRM Partner.code for every partner id. Independent of PublicSellerProfile:
   * a supplier product without an approved seller profile must still expose
   * the code-only marketplace marker.
   */
  private async partnerCodesOf(partnerIds: Array<string | null>): Promise<Map<string, string>> {
    const unique = [...new Set(partnerIds.filter((id): id is string => Boolean(id)))];
    if (unique.length === 0) return new Map();
    const partners = await this.prisma.partner.findMany({
      where: { id: { in: unique } },
      select: { id: true, code: true },
    });
    return new Map(partners.map((p) => [p.id, p.code]));
  }

  private async sellersOf(partnerIds: Array<string | null>): Promise<Map<string, PublicSeller>> {
    const unique = [...new Set(partnerIds.filter((id): id is string => Boolean(id)))];
    if (unique.length === 0) return new Map();
    const [profiles, partners] = await Promise.all([
      this.prisma.publicSellerProfile.findMany({ where: { partnerId: { in: unique } } }),
      this.prisma.partner.findMany({ where: { id: { in: unique } }, select: { id: true, code: true } }),
    ]);
    const codeByPartner = new Map(partners.map((p) => [p.id, p.code]));
    const out = new Map<string, PublicSeller>();
    for (const p of profiles) {
      // HIDDEN (status) — идентичность не показывается; APPROVED — показываем по visibilityMode.
      if (p.status !== "APPROVED") continue;
      out.set(p.partnerId, this.toPublicSeller(p, codeByPartner.get(p.partnerId) ?? null));
    }
    return out;
  }

  /** Seller-safe маппинг профиля по visibilityMode. Никаких raw CRM полей. */
  private toPublicSeller(
    p: {
      publicId: string;
      partnerId: string;
      status: string;
      visibilityMode: string;
      publicDisplayName: string | null;
      countryCode: string | null;
      cityCode: string | null;
      verified: boolean;
      memberSince: Date;
    },
    partnerCode: string | null,
  ): PublicSeller {
    const mode = (["ANONYMOUS", "VERIFIED_ALIAS", "PUBLIC_BRAND"] as const).includes(p.visibilityMode as PublicSeller["visibilityMode"])
      ? (p.visibilityMode as PublicSeller["visibilityMode"])
      : "ANONYMOUS";
    const displayName = mode === "ANONYMOUS" ? null : (p.publicDisplayName ?? null);
    return {
      publicId: p.publicId,
      partnerCode,
      displayName,
      visibilityMode: mode,
      verified: p.verified,
      memberSince: p.memberSince.toISOString(),
      // FIX 2: коды, не labels. Локализацию выполняет клиент (RU/AZ/EN label).
      countryCode: p.countryCode,
      cityCode: p.cityCode,
    };
  }

  /**
   * Цена предложения для сравнения между поставщиками.
   * `startingPrice` уже публичная цена поставщика; валюта — его фактическая
   * (AZN, если курс был при синке). Сравнивать суммы в разных валютах нельзя,
   * поэтому «сравнимая» цена = приведённая к AZN по курсу поставщика.
   * Нет курса → исходная валюта и comparable=false (fail-open, без вранья).
   */
  private toComparablePrice(
    price: number,
    currency: string,
    partnerId: string | null,
    fx: SupplierFxByPartner,
  ): DisplayPrice {
    const shown = this.toDisplayPrice(new Prisma.Decimal(price), currency, partnerId, fx);
    return {
      amount: Number(shown.amount),
      currency: shown.currency || currency,
      comparable: (shown.currency || currency).toUpperCase() === "AZN",
    };
  }

  /**
   * Предложения отеля: минимальная цена + другие предложения.
   * Одно предложение на supplier-native отель (самый дешёвый продукт).
   * Публичный контур Marketplace: только продукты, видимые на витрине.
   */
  async getHotelOffers(hotelId: string): Promise<{
    hotelId: string;
    minPrice: number | null;
    minPartnerCode: string | null;
    minPriceCurrency: string;
    offers: Array<{
      supplierCode: string;
      externalKey: string;
      productId: string;
      productCode: string;
      productName: string;
      price: number | null;
      currency: string;
      sourceCurrency: string;
      comparable: boolean;
    }>;
  }> {
    const empty = { hotelId, minPrice: null, minPartnerCode: null, minPriceCurrency: "AZN", offers: [] };
    if (!this.hotelMatching) return empty;
    const offers = await this.hotelMatching.getOffersForHotel(hotelId, this.marketplaceWhere());
    if (offers.length === 0) return empty;

    const fx = await this.supplierFxByPartner(offers.map((o) => o.partnerId));
    const priced = offers.map((offer) => {
      const display = offer.price == null
        ? null
        : this.toComparablePrice(offer.price, offer.currency, offer.partnerId, fx);
      return {
        supplierCode: offer.supplierCode,
        externalKey: offer.externalKey,
        productId: offer.productId,
        productCode: offer.productCode,
        productName: offer.productName,
        price: display?.amount ?? null,
        currency: display?.currency ?? offer.currency,
        sourceCurrency: offer.currency,
        comparable: display?.comparable ?? false,
      };
    });

    // Минимум имеет смысл только если все цены в одной валюте: иначе нельзя
    // складывать AZN, USD и EUR. При смешанных валютах минимум не выдумываем.
    const currencies = new Set(priced.filter((o) => o.price != null).map((o) => o.currency.toUpperCase()));
    let minPrice: number | null = null;
    let minPartnerId: string | null = null;
    let minPriceCurrency = currencies.size === 1 ? [...currencies][0] : "AZN";
    if (currencies.size === 1) {
      for (const offer of priced) {
        if (offer.price == null) continue;
        if (minPrice === null || offer.price < minPrice) {
          minPrice = offer.price;
          minPartnerId = offers.find((o) => o.productId === offer.productId)?.partnerId ?? null;
        }
      }
    }
    // Публичный код партнёра (PAR-*), не internal partnerId и не supplierCode.
    const minPartnerCode = minPartnerId ? ((await this.partnerCodesOf([minPartnerId])).get(minPartnerId) ?? null) : null;

    priced.sort((a, b) => (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY));
    return { hotelId, minPrice, minPartnerCode, minPriceCurrency, offers: priced };
  }

  /**
   * Сопоставимые туры: минимальная цена + другие предложения.
   * Базовый тур проверяется на публичную видимость (иначе публичный endpoint
   * отдавал бы цену/название черновика по id — утечка внутренних данных).
   */
  async getComparableTours(productId: string): Promise<{
    productId: string;
    minPrice: number | null;
    /** Публичный CRM Partner.code лучшего предложения (не внутренний partnerId). */
    minPartnerCode: string | null;
    count: number;
    currency: string;
    comparable: Array<{
      id: string;
      code: string;
      title: string;
      price: number | null;
      currency: string;
      partnerCode: string | null;
      comparable: boolean;
    }>;
  }> {
    const empty = { productId, minPrice: null, minPartnerCode: null, count: 0, currency: "AZN", comparable: [] };
    if (!this.tourMatching) return empty;
    const base = await this.prisma.product.findFirst({
      where: { OR: [{ id: productId }, { code: productId }], ...this.marketplaceWhere() },
      select: { id: true, partnerId: true, attributes: true },
    });
    if (!base) throw new NotFoundError("Product not found");

    const alternatives = await this.tourMatching.findComparableTours(base.id, this.marketplaceWhere());
    const baseAttrs = (base.attributes ?? {}) as Record<string, unknown>;
    const basePrice = typeof baseAttrs.startingPrice === "number" ? baseAttrs.startingPrice : null;
    const baseCurrency = typeof baseAttrs.currency === "string" ? baseAttrs.currency : "AZN";

    const fx = await this.supplierFxByPartner([base.partnerId, ...alternatives.map((a) => a.partnerId)]);
    const baseDisplay = basePrice == null
      ? null
      : this.toComparablePrice(basePrice, baseCurrency, base.partnerId, fx);
    const priced = alternatives.map((item) => {
      const display = item.price == null
        ? null
        : this.toComparablePrice(item.price, item.currency, item.partnerId, fx);
      return {
        id: item.id,
        code: item.code,
        title: item.title,
        price: display?.amount ?? null,
        currency: display?.currency ?? item.currency,
        partnerCode: null as string | null, // ниже заменяется публичным кодом, не internal partnerId
        comparable: display?.comparable ?? false,
      };
    });

    const partnerIdById = new Map(alternatives.map((a) => [a.id, a.partnerId] as const));
    const withPrice: Array<{ price: number; currency: string; partnerId: string | null }> = [];
    if (baseDisplay) withPrice.push({ price: baseDisplay.amount, currency: baseDisplay.currency, partnerId: base.partnerId });
    for (const item of priced) {
      if (item.price != null) withPrice.push({ price: item.price, currency: item.currency, partnerId: partnerIdById.get(item.id) ?? null });
    }
    const currencies = new Set(withPrice.map((entry) => entry.currency.toUpperCase()));
    let minPrice: number | null = null;
    let minPartnerId: string | null = null;
    if (currencies.size === 1) {
      for (const entry of withPrice) {
        if (minPrice === null || entry.price < minPrice) {
          minPrice = entry.price;
          minPartnerId = entry.partnerId;
        }
      }
    }

    // Наружу отдаём только публичный код партнёра; internal partnerId остаётся
    // внутри сервиса (нужен лишь для курсов и выбора минимума).
    const partnerCodes = await this.partnerCodesOf(withPrice.map((entry) => entry.partnerId));
    for (const item of priced) {
      const pid = partnerIdById.get(item.id);
      item.partnerCode = pid ? (partnerCodes.get(pid) ?? null) : null;
    }
    priced.sort((a, b) => (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY));
    return {
      productId,
      minPrice,
      minPartnerCode: minPartnerId ? (partnerCodes.get(minPartnerId) ?? null) : null,
      count: 1 + alternatives.length,
      currency: currencies.size === 1 ? [...currencies][0] : baseDisplay?.currency ?? baseCurrency,
      comparable: priced,
    };
  }

  /**
   * FIX 1 review: стабильный public media delivery — разрешение фактического
   * файла. Доступна ТОЛЬКО media текущей PUBLISHED версии продукта:
   *  - media.status != PUBLISHED (draft/staged, media ProductDraft N+1) → 404;
   *  - владелец-Product не публично видим (DRAFT/ARCHIVED/без publishedAt) → 404.
   * Delivery strategy здесь — короткоживущий signed redirect на приватный bucket
   * (proxy/CDN можно подставить позже, контракт не меняется). Moderation preview
   * остаётся на ОТДЕЛЬНОМ short-lived signed контракте (signedPreviewUrl).
   */
  async getPublicMediaUrl(mediaId: string, derivative: PublicMediaDerivative): Promise<{ url: string; mimeType: string }> {
    const media = await this.prisma.productMedia.findUnique({
      where: { id: mediaId, product: { publicationChannels: { some: {} } } },
      select: {
        id: true,
        status: true,
        mimeType: true,
        thumbnailStorageKey: true,
        largeStorageKey: true,
        product: { select: { status: true, publishedAt: true } },
      },
    });
    if (!media || media.status !== "PUBLISHED" || !PublicCatalogService.isPubliclyVisible(media.product.status, media.product.publishedAt)) {
      throw new NotFoundError("Media not found");
    }
    const key = derivative === "thumb" ? media.thumbnailStorageKey : media.largeStorageKey;
    const url = await this.storage.getSignedReadUrl(key, SIGNED_URL_TTL_SECONDS);
    return { url, mimeType: media.mimeType };
  }
}
