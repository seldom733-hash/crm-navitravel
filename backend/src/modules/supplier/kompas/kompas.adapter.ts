/**
 * KOMPAS Supplier Adapter — Playwright-based web scraper.
 *
 * Implements SupplierAdapter for the KOMPAS/SAMO platform.
 * §7: Departure city fixed to Baku (TOWNFROMINC=1411).
 * §10: Discovers all countries and programs from Baku.
 * §AZN: every price request carries CURRENCY=13 → the supplier answers in AZN
 * (SAMO `envCurrencyAznInc`, owner-verified request; mirrors ANEX's
 * `ANEX_CURRENCY_INC=26`). The read-path then converts nothing: an AZN source
 * is an identity in SupplierFxRateService.resolveSafe, and markup is applied
 * to the AZN amount (convert-then-markup degenerates to markup-only).
 *
 * CAPTCHA Human-in-the-Loop (implemented 20.09):
 * KOMPAS may return real CAPTCHA (#captchaForm / #icaptcha.captcha-self data:image/jpeg;base64).
 * Detected via isCaptchaPresent(); image extracted via getCaptchaImageSrc().
 * Challenge created in KompasCaptchaStore (same BrowserContext/Page, TTL 7m),
 * surfaced as {status:"CAPTCHA_REQUIRED"}; user solves in TravelHub modal (#fcaptcha),
 * verified via submitCaptchaAnswer() in SAME context, then original
 * search/priceCalendar/refreshPrice resumed via resumeOperationAfterCaptcha().
 * No OCR / bypass; no secrets logged. IP change remains aValid fallback but not required.
 */
import { Injectable, Logger, OnModuleDestroy, Optional } from "@nestjs/common";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { KompasCaptchaRequiredException } from "./kompas-captcha.exception";
import { KompasCaptchaStore } from "./kompas-captcha.store";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type {
  SupplierAdapter,
  SupplierSearchQuery,
  SupplierOffer,
  SupplierOfferDetail,
  SupplierOfferRef,
  SupplierPriceSnapshot,
  SupplierAvailabilitySnapshot,
  SupplierAvailability,
  PriceCalendarQuery,
  PriceCalendarResult,
  PriceCalendarEntry,
  SupplierGeoOption,
} from "../supplier.types";
import { priceUnavailable } from "../supplier.types";
import { withCatalogCoverage, recordCatalogError, recordCatalogPage } from "../catalog/catalog-coverage";
import { parseSamoHotelDynamic } from "../samo-hotel-dict";
import { supplierGuard } from "../supplier-http-guard";

const KOMPAS_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36";

export interface KompasSearchQuery extends SupplierSearchQuery {
  programGroupInc?: string;
  stars?: string;
  starsAny?: boolean;
  towns?: string;
  townsAny?: boolean;
  hotelTypes?: string;
  freightType?: string;
  userFilter?: string;
  showTheBest?: boolean;
  stateFrom?: string;
  catClaim?: string;
}

/** §7: Fixed departure city — Baku only */
const BAKU_TOWNFROMINC = "1411";

/**
 * KOMPAS SAMO NIGHTS_FROM select only contains options 3–14.
 * Values outside this range are NOT silently clamped — the adapter
 * throws to prevent silent fallback to wrong results.
 */
const KOMPAS_NIGHTS_MIN = 3;
const KOMPAS_NIGHTS_MAX = 14;

/**
 * Confirmed supplier contract (owner-supplied real request): the child
 * composition travels as ONE comma-separated param — `AGES=1,6,7` — on the
 * native `samo_action=PRICES` request. The form's AGE1..AGE3 selects stay the
 * internal representation for ≤3 children; this network-layer rewrite
 * guarantees the supplier-facing URL always carries the full canonical list
 * (any child count, original ordering). KOMPAS-specific — not shared with
 * other suppliers.
 */
export function applyKompasAgesParam(url: string, childAges: number[]): string {
  if (!childAges.length) return url;
  const csv = childAges.join(",");
  return /AGES=/.test(url)
    ? url.replace(/AGES=[^&]*/g, `AGES=${csv}`)
    : `${url}${url.includes("?") && !url.endsWith("?") ? "&" : ""}AGES=${csv}`;
}

/**
 * §AZN: SAMO currency id for AZN (`envCurrencyAznInc` on the KOMPAS site).
 *
 * The site's own form posts CURRENCY=2 (USD) by default; asking for AZN means
 * the supplier itself does the conversion, so the read-path must not convert
 * again (AZN source → identity in SupplierFxRateService.resolveSafe). Mirrors
 * the ANEX pattern (`ANEX_CURRENCY_INC = "26"` → AZN).
 */
export const KOMPAS_CURRENCY_INC = "13";

/**
 * Force the supplier-facing CURRENCY param on a PRICES URL — the network-layer
 * twin of `applyKompasAgesParam`. Applied in BOTH PRICES interceptors
 * (search() + searchReusePage()) so the form's own default (CURRENCY=2 → USD)
 * can never leak USD numbers into the AZN pipeline, including pagination and
 * the nights fan-out (every follow-up PRICES request goes through the same
 * interceptor).
 */
export function applyKompasCurrencyParam(url: string): string {
  return /CURRENCY=/.test(url)
    ? url.replace(/CURRENCY=[^&]*/g, `CURRENCY=${KOMPAS_CURRENCY_INC}`)
    : `${url}${url.includes("?") && !url.endsWith("?") ? "&" : ""}CURRENCY=${KOMPAS_CURRENCY_INC}`;
}

/**
 * One parsed `tr.price_info` row from a `/search_hotel` PRICES response.
 * Field names mirror the DOM classes / class-key tokens on the row (see
 * probe 2026-10-12): the row structure is identical to the tour search, but
 * carries hotel-specific cells (hotel name + city, room, meal).
 */
export interface KompasHotelRawRow {
  stateInc: string;
  hotelKey: string;
  tourKey: string;
  spoKey: string;
  mealKey: string;
  roomKey: string;
  nights: number;
  checkIn: string; // YYYYMMDD
  adults: number;
  children: number;
  /** Hotel display name (may already embed stars, e.g. «SIESTA BEACH HOTEL 3*»). */
  hotelName: string;
  /** City in parentheses after the hotel link (e.g. «(Бодрум)»), empty if absent. */
  city: string;
  /** Meal display text from the meal cell («RO», «BB», «ROOM ONLY»…). */
  meal: string;
  /** Room text from the room cell («Studio Room / DBL»), empty if absent. */
  room: string;
  /** Visible converted price (the number in data-converted-price-number). */
  price: number;
  /** Supplier currency code (data-currency_title — «AZN» since §AZN, «USD» in legacy captures). */
  currency: string;
  /** hotel_redirect.php target — yields country/city/slug (/turkey/bodrum/hotel/). */
  hotelHref: string;
}

@Injectable()
export class KompasSupplierAdapter implements SupplierAdapter, OnModuleDestroy {
  readonly code = "KOMPAS";
  readonly name = "KOMPAS (SAMO)";
  readonly enabled = true;

  private readonly logger = new Logger(KompasSupplierAdapter.name);
  private browser: Browser | null = null;
  private readonly browserLock = new Map<string, Promise<Browser>>();

  private readonly baseUrl: string;
  private static readonly MAX_PAGES = 60;
  private static readonly PAGE_DELAY_MS = 1_000;
  // §NIGHTS-FANOUT: per-night re-submits read fewer pages — the goal is night
  // diversity, not the full 5000-row supplier cap per night.
  private static readonly FANOUT_MAX_PAGES = 10;
  private static readonly FANOUT_ROW_WAIT_MS = 30_000;
  // Upper bound of distinct nights re-submitted during a fan-out (a 3..30
  // request must not trigger 27 sequential browser searches).
  private static readonly NIGHTS_FANOUT_MAX = 10;
  // The supplier caps wide result sets at 5000 rows sorted by nights ascending
  // and flags the payload with «Обработаны не все данные» (u-escaped inside the
  // JS response and/or raw UTF-8).
  private static readonly TRUNCATION_NOTICE_ESCAPED =
    "\\u041e\\u0431\\u0440\\u0430\\u0431\\u043e\\u0442\\u0430\\u043d\\u044b";
  private static readonly TRUNCATION_NOTICE_RAW = "Обработаны не все данные";
  private static readonly TOURINC_DELAY_MS = 1_500;
  private static readonly CALENDAR_WINDOW_DAYS = 31;

  constructor(@Optional() private readonly captchaStore?: KompasCaptchaStore) {
    this.baseUrl = process.env.KOMPAS_BASE_URL || "https://online.az.kompastour.com";
    this.logger.log(`KOMPAS adapter initialized: baseUrl=${this.baseUrl}`);
  }

  // ── Program Discovery ─────────────────────────────────────────────

  /**
   * §10: Discover all available countries from Baku, then all programs per country.
   * Returns complete tour dictionary for KOMPAS from Baku.
   */
  async discoverCountriesAndPrograms(): Promise<
    Array<{ countryId: string; countryName: string; programs: Array<{ value: string; name: string }> }>
  > {
    let page: Page | null = null;
    try {
      const browser = await this.getBrowser();
      const context = await browser.newContext({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
        locale: "ru-RU",
      });
      page = await context.newPage();

      await page.goto(`${this.baseUrl}/search_tour`, { waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForFunction(
        () => typeof (window as any).samo !== "undefined" && (window as any).samo.page_ready === true,
        { timeout: 15_000 },
      );

      // Close popups
      await page.evaluate(() => {
        document.getElementById("samo_popup")?.remove();
        document.getElementById("samo_popup_mini")?.remove();
      });

      // §7: Set TOWNFROMINC to Baku
      await this.setSamoSelect(page, "TOWNFROMINC", BAKU_TOWNFROMINC);
      // STATEINC is populated asynchronously by SAMO after the departure town
      // changes. Waiting a fixed 500ms captured only the initial 3-country
      // default and made the country refresh delete valid countries.
      await page.waitForTimeout(1_500);
      try {
        await page.waitForFunction(
          () => document.querySelectorAll("select[name=STATEINC] option").length > 5,
          { timeout: 10_000 },
        );
      } catch {
        this.logger.warn("KOMPAS discover: STATEINC options did not expand after selecting Baku");
      }

      // Get all country options
      const countries = await page.evaluate(() => {
        const sel = document.querySelector("select[name=STATEINC]") as HTMLSelectElement | null;
        if (!sel) return [];
        return Array.from(sel.options)
          .filter((o) => o.value !== "0" && o.value !== "")
          .map((o) => ({ value: o.value, name: o.text.trim() }));
      });

      this.logger.log(`KOMPAS: ${countries.length} countries from Baku`);

      const result: Array<{ countryId: string; countryName: string; programs: Array<{ value: string; name: string }> }> = [];

      for (const country of countries) {
        // Select country
        await this.setSamoSelect(page, "STATEINC", country.value);
        await page.waitForTimeout(500);

        // SAMO may reset TOWNFROMINC — verify and re-set Baku
        const currentTown = await page.evaluate(() => {
          const sel = document.querySelector("select[name=TOWNFROMINC]") as HTMLSelectElement | null;
          return sel?.value ?? "";
        });
        if (currentTown !== BAKU_TOWNFROMINC) {
          this.logger.warn(`discover: TOWNFROMINC reset to ${currentTown} after STATEINC, re-setting Baku`);
          await this.setSamoSelect(page, "TOWNFROMINC", BAKU_TOWNFROMINC);
          await page.waitForTimeout(500);
          // Re-select the country after re-setting TOWNFROMINC
          await this.setSamoSelect(page, "STATEINC", country.value);
          await page.waitForTimeout(500);
        }

        // Read TOURINC options for this country
        const programs = await page.evaluate(() => {
          const sel = document.querySelector("select[name=TOURINC]") as HTMLSelectElement | null;
          if (!sel) return [];
          return Array.from(sel.options)
            .filter((o) => o.value !== "0" && o.value !== "")
            .map((o) => ({ value: o.value, name: o.text.trim() }));
        });

        this.logger.log(`KOMPAS country ${country.name} (${country.value}): ${programs.length} programs`);
        result.push({ countryId: country.value, countryName: country.name, programs });
      }

      await context.close();
      return result;
    } catch (err) {
      this.logger.error(`KOMPAS country/program discovery failed: ${(err as Error).message}`);
      if (page) await page.context().close().catch(() => {});
      return [];
    }
  }

  /**
   * Discover countries from the stay-only `/search_hotel` STATEINC select.
   * This dictionary is wider than the tour dictionary (53 vs ~23) and must not
   * be replaced by tour discovery.
   */
  async discoverHotelCountries(): Promise<Array<{ countryId: string; countryName: string }>> {
    let page: Page | null = null;
    try {
      const browser = await this.getBrowser();
      const context = await browser.newContext({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
        locale: "ru-RU",
      });
      page = await context.newPage();
      await page.goto(`${this.baseUrl}/search_hotel`, { waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForFunction(
        () => typeof (window as any).samo !== "undefined" && (window as any).samo.page_ready === true,
        { timeout: 15_000 },
      );
      await page.evaluate(() => {
        document.getElementById("samo_popup")?.remove();
        document.getElementById("samo_popup_mini")?.remove();
      });
      const countries = await page.evaluate(() => {
        const sel = document.querySelector("select[name=STATEINC]") as HTMLSelectElement | null;
        if (!sel) return [] as Array<{ countryId: string; countryName: string }>;
        return Array.from(sel.options)
          .filter((o) => o.value !== "0" && o.value !== "")
          .map((o) => ({ countryId: o.value, countryName: o.text.trim() }));
      });
      this.logger.log(`KOMPAS hotels: ${countries.length} countries discovered`);
      await context.close();
      return countries;
    } catch (err) {
      this.logger.error(`KOMPAS hotel country discovery failed: ${(err as Error).message}`);
      if (page) await page.context().close().catch(() => {});
      return [];
    }
  }

  /**
   * Legacy: discover programs for a specific country from Baku.
   */
  async discoverPrograms(countryId?: string): Promise<Array<{ value: string; name: string }>> {
    let page: Page | null = null;
    try {
      const browser = await this.getBrowser();
      const context = await browser.newContext({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
        locale: "ru-RU",
      });
      page = await context.newPage();

      await page.goto(`${this.baseUrl}/search_tour`, { waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForFunction(
        () => typeof (window as any).samo !== "undefined" && (window as any).samo.page_ready === true,
        { timeout: 15_000 },
      );

      await page.evaluate(() => {
        document.getElementById("samo_popup")?.remove();
        document.getElementById("samo_popup_mini")?.remove();
      });

      // §7: Set Baku
      await this.setSamoSelect(page, "TOWNFROMINC", BAKU_TOWNFROMINC);
      await page.waitForTimeout(500);

      // If country specified, select it
      if (countryId) {
        await this.setSamoSelect(page, "STATEINC", countryId);
        await page.waitForTimeout(500);
      }

      const programs = await page.evaluate(() => {
        const sel = document.querySelector("select[name=TOURINC]") as HTMLSelectElement | null;
        if (!sel) return [];
        return Array.from(sel.options)
          .filter((o) => o.value !== "0" && o.value !== "")
          .map((o) => ({ value: o.value, name: o.text.trim() }));
      });

      await context.close();
      this.logger.log(`KOMPAS discovered ${programs.length} programs`);
      return programs;
    } catch (err) {
      this.logger.error(`KOMPAS program discovery failed: ${(err as Error).message}`);
      if (page) await page.context().close().catch(() => {});
      return [];
    }
  }

  // ── Search ─────────────────────────────────────────────────────────

  async search(query: SupplierSearchQuery): Promise<SupplierOffer[]> {
    const startTime = Date.now();
    let page: Page | null = null;

    // §4: Validate nights range BEFORE launching browser.
    // KOMPAS SAMO NIGHTS_FROM has options 3–14 only.
    // Values outside this range cause silent fallback (browser clears selection).
    // We reject explicitly to prevent wrong results.
    if (query.nightsFrom && (query.nightsFrom < KOMPAS_NIGHTS_MIN || query.nightsFrom > KOMPAS_NIGHTS_MAX)) {
      throw new Error(
        `KOMPAS supports nights ${KOMPAS_NIGHTS_MIN}–${KOMPAS_NIGHTS_MAX} in the verified context. ` +
        `Requested nightsFrom: ${query.nightsFrom}.`
      );
    }
    if (query.nightsTo && (query.nightsTo < KOMPAS_NIGHTS_MIN || query.nightsTo > KOMPAS_NIGHTS_MAX)) {
      throw new Error(
        `KOMPAS supports nights ${KOMPAS_NIGHTS_MIN}–${KOMPAS_NIGHTS_MAX} in the verified context. ` +
        `Requested nightsTo: ${query.nightsTo}.`
      );
    }

    try {
      const browser = await this.getBrowser();
      const context = await browser.newContext({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
        locale: "ru-RU",
      });
      page = await context.newPage();

      this.logger.debug("KOMPAS: navigating to search_tour");
      await page.goto(`${this.baseUrl}/search_tour`, { waitUntil: "networkidle", timeout: 60_000 });

      await page.waitForFunction(
        () => typeof (window as any).samo !== "undefined" && (window as any).samo.page_ready === true,
        { timeout: 15_000 },
      );

      // CAPTCHA check immediately after navigation — KOMPAS may show it before any filters.
      if (await this.isCaptchaPresent(page)) {
        await this.autoSolveCaptchaOrThrow(page, context, "search", query);
      }

      // Close popups
      await page.evaluate(() => {
        document.getElementById("samo_popup")?.remove();
        document.getElementById("samo_popup_mini")?.remove();
      });

      // §AZN: ask for AZN (CURRENCY=13) BEFORE the dependent selects — a
      // currency change may re-render the form; the PRICES interceptor below
      // guarantees the param on the wire regardless of the control's presence.
      await this.setSamoSelect(page, "CURRENCY", KOMPAS_CURRENCY_INC, true);

      // §7: TOWNFROMINC = Baku ALWAYS
      await this.setSamoSelect(page, "TOWNFROMINC", BAKU_TOWNFROMINC);
      await page.waitForTimeout(500);
      // Wait for STATEINC options to populate for Baku (Turkey 17 should appear)
      const resolvedStateId =
        this.mapStateInc(query.destination) ??
        this.mapStateInc(query.country);
      if (resolvedStateId) {
        try {
          await page.waitForFunction(
            (sid: string) => !!document.querySelector(`select[name=STATEINC] option[value="${sid}"]`),
            resolvedStateId,
            { timeout: 10_000 },
          );
        } catch {}
      }
      await page.waitForTimeout(500);

// STATEINC (destination country) — set from query if provided
      // Resolve STATEINC from country name OR ISO-2 code. Order matters:
      // destination may hold a resort/city display name ("Аль-Джаддаф") that
      // cannot resolve — country (ISO-2 or name) must win in that case.
      const stateId =
        this.mapStateInc(query.destination) ??
        this.mapStateInc(query.country) ??
        this.deriveStateIncFromTourIncName(query.tourIncName) ??
        this.deriveStateIncFromTourIncName(query.tourIncNames?.[0]);
      if (!stateId) {
        // Never fall back to the supplier form's default country — it silently
        // returns another country's tours (e.g. Maldives/India) for the
        // selected date. Fail explicitly so the aggregator isolates KOMPAS.
        throw new Error(
          `KOMPAS: UNSUPPORTED destination "${query.destination ?? query.country ?? ""}" — ` +
            `cannot resolve STATEINC (country/destination required)`,
        );
      }
      {
        await this.setSamoSelect(page, "STATEINC", stateId);
        await page.waitForTimeout(500);
        const selectedState = async (): Promise<string> =>
          page!.evaluate(() => {
            const sel = document.querySelector("select[name=STATEINC]") as HTMLSelectElement | null;
            return sel?.value ?? "";
          });
        let appliedState = await selectedState();
        if (appliedState !== stateId) {
          // The option list can be re-rendered after TOWNFROMINC/CURRENCY.
          // Retry once explicitly; never submit with the previous country.
          this.logger.warn(
            `KOMPAS: STATEINC=${stateId} was reset to ${appliedState || "?"}; re-applying`,
          );
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          await this.setSamoSelect(page, "STATEINC", stateId);
          await page.waitForTimeout(500);
          appliedState = await selectedState();
        }
        if (appliedState !== stateId) {
          const available = await page!.evaluate(() => {
            const sel = document.querySelector("select[name=STATEINC]") as HTMLSelectElement | null;
            return Array.from(sel?.options ?? [])
              .map((option) => `${option.value}:${option.textContent?.trim() ?? ""}`)
              .join(", ");
          });
          throw new Error(
            `KOMPAS: STATEINC=${stateId} is not available for departure Baku ` +
              `(form offers ${available || "no states"}); refusing to run a search for a different country`,
          );
        }
        // Wait for TOURINC options for this country to populate
        if (query.tourIncValue) {
          try {
            await page.waitForFunction(
              (tid: string) => !!document.querySelector(`select[name=TOURINC] option[value="${tid}"]`),
              query.tourIncValue,
              { timeout: 10_000 },
            );
          } catch {}
        }
        await page.waitForTimeout(500);
        // SAMO may reset TOWNFROMINC after STATEINC change — verify and re-set Baku
        const currentTown = await page.evaluate(() => {
          const sel = document.querySelector("select[name=TOWNFROMINC]") as HTMLSelectElement | null;
          return sel?.value ?? "";
        });
        if (currentTown !== BAKU_TOWNFROMINC) {
          this.logger.warn(`TOWNFROMINC was reset to ${currentTown} after STATEINC, re-setting Baku`);
          await this.setSamoSelect(page, "TOWNFROMINC", BAKU_TOWNFROMINC);
          await page.waitForTimeout(500);
          await this.setSamoSelect(page, "STATEINC", stateId);
          await page.waitForTimeout(500);
        }
      }

// TOURINC program
      if (query.tourIncValue) {
        await page.evaluate((val: string) => {
          const sel = document.querySelector("select[name=TOURINC]") as HTMLSelectElement | null;
          if (sel) {
            sel.value = val;
            sel.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }, query.tourIncValue);
        await page.waitForTimeout(KompasSupplierAdapter.TOURINC_DELAY_MS);
        this.logger.debug(`Set TOURINC to ${query.tourIncValue} (${query.tourIncName ?? "?"})`);
      } else {
        // «Любой»: force the program select to TOURINC=0. The fresh form's
        // default option is a concrete program (live capture posted
        // TOURINC=3332 «Стамбул из Баку»), which silently narrowed the
        // generic country search to that single program.
        await page.evaluate(() => {
          const sel = document.querySelector("select[name=TOURINC]") as HTMLSelectElement | null;
          if (sel && sel.value !== "0") {
            sel.value = "0";
            sel.dispatchEvent(new Event("change", { bubbles: true }));
          }
        });
        await page.waitForTimeout(KompasSupplierAdapter.TOURINC_DELAY_MS);
        this.logger.debug("No tourIncValue — forced TOURINC to 0 («Любой»)");
      }
      // Wait for hotel list for this program (or the «Любой» list) to
      // populate if hotel filter is needed
      if (query.hotelExternalId) {
        try {
          await page.waitForFunction(
            (hid: string) => !!document.querySelector(`#hotel${hid}`),
            query.hotelExternalId,
            { timeout: 10_000 },
          );
        } catch {}
        await page.waitForTimeout(500);
      }

      // Nights, adults, children
      // Validation already done at top of search() — no need to re-check here.
      const nightsFrom = query.nightsFrom;
      const nightsTo = query.nightsTo;
      if (nightsFrom) await this.setSamoSelect(page, "NIGHTS_FROM", String(nightsFrom));
      if (nightsTo) await this.setSamoSelect(page, "NIGHTS_TILL", String(nightsTo));
      if (query.adults && query.adults > 0) await this.setSamoSelect(page, "ADULT", String(query.adults));
      if (query.children !== undefined && query.children !== null) {
        await this.setSamoSelect(page, "CHILD", String(query.children));
      }
      const ages = query.childAges ?? [];
      if (ages.length >= 1) await this.setSamoSelect(page, "AGE1", String(ages[0]));
      if (ages.length >= 2) await this.setSamoSelect(page, "AGE2", String(ages[1]));
      if (ages.length >= 3) await this.setSamoSelect(page, "AGE3", String(ages[2]));

      // Additional KOMPAS-specific filters
      const kq = query as KompasSearchQuery;
      // §STARS: hotel category — aggregator-resolved native ids
      // (starKeys via SupplierGeoLink kind=STAR); kq.stars wins when set
      // explicitly (searchContext passthrough).
      const starsVal = kq.stars ?? query.starKeys?.["KOMPAS"];
      if (starsVal) await this.setSamoSelect(page, "STARS", starsVal);
      if (kq.towns) await this.setSamoSelect(page, "TOWNS", kq.towns, true);
      if (kq.freightType) await this.setSamoSelect(page, "FREIGHTTYPE", kq.freightType);
      if (kq.hotelTypes) await this.setSamoSelect(page, "HOTELTYPES", kq.hotelTypes);

      // §8: Hotel checkbox — check specific hotel when hotelExternalId is provided.
      // This causes the PRICES request to include HOTELS=<id> + HOTELS_ANY=0,
      // returning only offers for the selected hotel (server-side filtering).
      let hotelFilterApplied = false;
      if (query.hotelExternalId) {
        const hotelId = query.hotelExternalId;
        hotelFilterApplied = await page.evaluate((id: string) => {
          // Enable hotel selection mode
          const sel = document.querySelector('input[name=HOTELS_SEL]') as HTMLInputElement | null;
          if (sel && !sel.checked) sel.click();

          // Uncheck "any hotel" to enable specific hotel filtering
          const any = document.querySelector('input[name=HOTELS_ANY]') as HTMLInputElement | null;
          if (any && any.checked) any.click();

          // Check the specific hotel checkbox
          const cb = document.querySelector(`#hotel${id}`) as HTMLInputElement | null;
          if (cb && !cb.checked) {
            cb.click();
            return true;
          }
          return cb?.checked ?? false;
        }, hotelId);
        if (hotelFilterApplied) {
          this.logger.debug(`KOMPAS: checked hotel checkbox for ID ${hotelId}`);
        } else {
          this.logger.warn(`KOMPAS: hotel checkbox #hotel${hotelId} not found in DOM`);
        }
        await page.waitForTimeout(500);
      }

      // Set dates via DOM
      if (query.departureDateFrom && query.departureDateTo) {
        const begDate = this.isoToSamodate(query.departureDateFrom);
        const endDate = this.isoToSamodate(query.departureDateTo);
        await page.evaluate(
          ({ beg, end }: { beg: string; end: string }) => {
            for (const [name, val] of [["CHECKIN_BEG", beg], ["CHECKIN_END", end]]) {
              const input = document.querySelector(`input[name=${name}]`) as HTMLInputElement | null;
              if (input) {
                input.value = val;
                input.dispatchEvent(new Event("change", { bubbles: true }));
              }
            }
          },
          { beg: begDate, end: endDate },
        );
      }

      // Intercept PRICES request to force hotel filter and rewrite dates
      const routeDates = query.departureDateFrom && query.departureDateTo
        ? { beg: query.departureDateFrom.replace(/-/g, ""), end: query.departureDateTo.replace(/-/g, "") }
        : null;

      let pricesRequested = false;
      let pricesResponse: { status: number; len: number; body: string } | null = null;
      // Resolves when the server answers PRICES with a payload carrying no
      // price rows at all — an honest "no tours for these params" (live:
      // a result page embeds 200–520KB of ehtml, an empty answer is ~1.4KB).
      let resolvePricesEmpty: () => void = () => {};
      const pricesEmptyAnswer = new Promise<void>((resolve) => {
        resolvePricesEmpty = resolve;
      });
      // §NIGHTS-FANOUT: per-night re-submits need their OWN honest-empty
      // signal (pricesEmptyAnswer resolves once, for the first search).
      let pricesEmptyWaiter: (() => void) | null = null;
      page.on("response", (res) => {
        const u = res.url();
        // §DOLOAD: cover PRICES and the async dynamic follow-ups — BG-like
        // states answer PRICES with an empty script + samo.location → DOLOAD=1
        // and deliver the rows later via samo_action=getPricesDynamic; the
        // DOM race below then wins on the rows that render after the redirect.
        const isPrices = u.includes("samo_action=PRICES");
        const isDynamic =
          u.includes("samo_action=getPricesDynamic") ||
          u.includes("samo_action=checkDynamicPricesStatus");
        if (!isPrices && !isDynamic) return;
        void res
          .text()
          .then((text) => {
            const hasRows = text.includes("price_info");
            pricesResponse = { status: res.status(), len: text.length, body: text };
            this.logger.debug(
              `KOMPAS PRICES response: status=${res.status()} len=${text.length} hasRows=${hasRows} head=${JSON.stringify(text.slice(0, 300))}`,
            );
            // Honest "no tours": PRICES answered inline without a single price
            // row AND without signalling the async dynamic flow (a DOLOAD
            // redirect) — resolving the race on a DOLOAD-signalling empty would
            // abort while getPricesDynamic is still bringing the rows.
            if (!hasRows && isPrices && !text.includes("DOLOAD=1")) {
              resolvePricesEmpty();
              pricesEmptyWaiter?.();
              pricesEmptyWaiter = null;
            }
          })
          .catch(() => {
            pricesResponse = { status: res.status(), len: -1, body: "" };
          });
      });
      await page.route("**samo_action=PRICES**", (route) => {
        pricesRequested = true;
        let url = route.request().url();
        const origUrl = url;
        // When hotel checkbox was checked, HOTELS=<id> is already in the URL from the form.
        // Only strip HOTELS when doing a generic search (no hotel checkbox).
        // With the checkbox properly checked, KOMPAS returns hotel-specific results.
        if (!hotelFilterApplied) {
          url = url.replace(/HOTELS=\d+&?/g, "").replace(/HOTELS_ANY=\d+&?/g, "");
        }
        // «Любой» (no program on the query): force TOURINC=0 at the network
        // layer too — the form may still post its default program (live
        // capture: TOURINC=3332), pinning a country-wide search to one
        // program.
        if (!query.tourIncValue) {
          url = /TOURINC=/.test(url)
            ? url.replace(/TOURINC=[^&]*/g, "TOURINC=0")
            : `${url}&TOURINC=0`;
        }
        // §TOWNS: city/resort filter — the site's own widget sends
        // TOWNS=<ids>&TOWNS_ANY=0 (verified supplier capture). The form has no
        // select[name=TOWNS] (custom popup), so inject at the network layer.
        const kqTowns = (query as KompasSearchQuery).towns;
        if (kqTowns) {
          url = url.replace(/TOWNS=[^&]*/g, `TOWNS=${kqTowns}`)
                   .replace(/TOWNS_ANY=\d+/g, "TOWNS_ANY=0");
        }
        // §STARS: hotel-category filter — same pattern as TOWNS: the STARS
        // checklistbox is a custom popup (no select[name=STARS]), so the
        // supplier's own widget sends STARS=<ids>&STARS_ANY=0 at the network
        // layer. starKeys come from the aggregator (SupplierGeoLink kind=STAR).
        if (starsVal) {
          url = /STARS=/.test(url)
            ? url.replace(/STARS=[^&]*/g, `STARS=${starsVal}`)
            : `${url}&STARS=${starsVal}`;
          url = /STARS_ANY=/.test(url)
            ? url.replace(/STARS_ANY=\d+/g, "STARS_ANY=0")
            : `${url}&STARS_ANY=0`;
          this.logger.log(`KOMPAS PRICES: hotel category filter STARS=${starsVal}`);
        }
        // §AGES: canonical childAges → supplier-facing AGES=<csv> (confirmed
        // contract, owner capture: AGES=1,6,7). Runs for every PRICES request
        // on this page (search + pagination), independent of the form's
        // AGE1..AGE3 selects.
        url = applyKompasAgesParam(url, query.childAges ?? []);
        // §AZN: CURRENCY=13 on EVERY PRICES request (search, pagination and
        // the nights fan-out all pass this interceptor) — the form's own
        // default is CURRENCY=2 (USD).
        url = applyKompasCurrencyParam(url);
        if (routeDates) {
          url = url.replace(/CHECKIN_BEG=\d*/g, `CHECKIN_BEG=${routeDates.beg}`)
                   .replace(/CHECKIN_END=\d*/g, `CHECKIN_END=${routeDates.end}`);
        }
        // §NIGHTS: the DOM select change does not reliably reach the PRICES URL
        // (verified live: NIGHTS_FROM stayed 3..14 despite a successful
        // setSamoSelect), so force the requested bounds at the network layer —
        // this is the single biggest speed win for KOMPAS (avoids the 5000-row
        // all-nights cap and the per-night fan-out).
        if (query.nightsFrom !== undefined && query.nightsFrom !== null) {
          url = /NIGHTS_FROM=/.test(url)
            ? url.replace(/NIGHTS_FROM=\d*/g, `NIGHTS_FROM=${query.nightsFrom}`)
            : `${url}&NIGHTS_FROM=${query.nightsFrom}`;
        }
        if (query.nightsTo !== undefined && query.nightsTo !== null) {
          url = /NIGHTS_TILL=/.test(url)
            ? url.replace(/NIGHTS_TILL=\d*/g, `NIGHTS_TILL=${query.nightsTo}`)
            : `${url}&NIGHTS_TILL=${query.nightsTo}`;
        }
        // §9: Force FREIGHT=1 (seats available on flight), FILTER=1 (no sales stop),
        // and PARTITION_PRICE=0 (no grouping — return all individual room/meal variants).
        if (!url.includes("FREIGHT=")) {
          url += "&FREIGHT=1";
        } else {
          url = url.replace(/FREIGHT=\d+/g, "FREIGHT=1");
        }
        if (!url.includes("FILTER=")) {
          url += "&FILTER=1";
        } else {
          url = url.replace(/FILTER=\d+/g, "FILTER=1");
        }
        if (!url.includes("PARTITION_PRICE=")) {
          url += "&PARTITION_PRICE=0";
        } else {
          url = url.replace(/PARTITION_PRICE=\d+/g, "PARTITION_PRICE=0");
        }
        this.logger.debug(`KOMPAS PRICES intercept: ${origUrl.slice(0,400)} -> ${url.slice(0,400)} hotelFilter=${hotelFilterApplied}`);
        route.continue({ url });
      });

      // Click search
      await page.evaluate(() => {
        document.getElementById("samo_popup")?.remove();
      });
      const searchBtn = await page.$(".load");
      if (!searchBtn) {
        this.logger.warn("KOMPAS: .load button not found");
        await context.close();
        return [];
      }

      await searchBtn.click({ force: true });

      // §: the site occasionally ignores the programmatic submit (handler not yet
      // attached / overlay) — then no PRICES request is ever issued, and we would
      // report "0 offers" for a city that does have data. It also sometimes sends
      // PRICES yet never renders tr.price_info (slow partition / anti-bot), which
      // is the same "0 offers" symptom. Re-submit via a DOM click (fires the
      // element's own handler regardless of overlays, keeps the route interceptor
      // active for TOWNS injection) — up to 3 attempts, 45s of waiting each.
      let rowsAppeared = false;
      const MAX_ROW_ATTEMPTS = 3;
      const ROW_WAIT_MS = 10_000;
      for (let attempt = 0; attempt < MAX_ROW_ATTEMPTS && !rowsAppeared; attempt++) {
        // Race the DOM against the server's answer: when PRICES comes back
        // without a single price row the answer is honest — there are no
        // tours for these params — and re-submitting cannot invent them.
        // (Without this, an empty search burned 3×45s ≈ 150s per attempt
        // cycle and blocked every multi-supplier search.)
        const raced = await Promise.race([
          page.waitForSelector("tr.price_info", { timeout: ROW_WAIT_MS })
            .then(() => "rows" as const)
            .catch(() => "timeout" as const),
          pricesEmptyAnswer.then(() => "empty" as const),
        ]);
        if (raced === "rows") {
          rowsAppeared = true;
          break;
        }
        if (raced === "empty") {
          if (await this.isCaptchaPresent(page)) {
            await this.autoSolveCaptchaOrThrow(page, context, "search", query);
          }
          // Short grace: a just-delivered result set still has to render.
          const lateRows = await page
            .waitForSelector("tr.price_info", { timeout: 5_000 })
            .then(() => true)
            .catch(() => false);
          if (lateRows) {
            rowsAppeared = true;
            break;
          }
          this.logger.warn(
            `KOMPAS: server answered PRICES without price rows — no tours for this search (attempt ${attempt + 1}/${MAX_ROW_ATTEMPTS})`,
          );
          await context.close();
          return [];
        }
        // raced === "timeout": PRICES answered with rows but they never
        // rendered (slow partition / anti-bot) or no PRICES went out at all —
        // legacy behavior: captcha check, re-submit, diagnostics.
        if (await this.isCaptchaPresent(page)) {
          await this.autoSolveCaptchaOrThrow(page, context, "search", query);
        }
        if (attempt < MAX_ROW_ATTEMPTS - 1) {
          await page.waitForTimeout(1_500);
          const retried = await page
            .evaluate(() => {
              document.getElementById("samo_popup")?.remove();
              const btn = document.querySelector<HTMLElement>(".load");
              if (!btn) return false;
              btn.click();
              return true;
            })
            .catch(() => false);
          if (retried) {
            this.logger.warn(
              pricesRequested
                ? `KOMPAS: no price rows after attempt ${attempt + 1}/${MAX_ROW_ATTEMPTS} (PRICES sent) — re-submitting`
                : `KOMPAS: search submit was not sent (no PRICES request) — retrying`,
            );
            continue;
          }
        }
        // Debug: dump page title + first 500 chars of body for diagnostics
        const dbg = await page.evaluate(() => ({
          title: document.title,
          url: location.href,
          bodySnippet: document.body?.innerText?.slice(0, 500) ?? "",
          hasCaptcha: !!document.querySelector("#captchaForm, #icaptcha, #fcaptcha"),
          rowPrice: document.querySelectorAll("tr.price_info").length,
          rowAll: document.querySelectorAll("tr").length,
        })).catch(() => null);
        const pr = pricesResponse as { status: number; len: number; body: string } | null;
        this.logger.warn(
          pricesRequested
            ? `KOMPAS: search submitted but no rows appeared. resp=${pr ? `status=${pr.status} len=${pr.len}` : "none"} page=${JSON.stringify(dbg)}`
            : `KOMPAS: no price_info rows appeared. page=${JSON.stringify(dbg)}`,
        );
        await context.close();
        return [];
      }
      if (!rowsAppeared) {
        await context.close();
        return [];
      }

      // CAPTCHA may also appear together with empty result (anti-bot HTML).
      if (await this.isCaptchaPresent(page)) {
        await this.autoSolveCaptchaOrThrow(page, context, "search", query);
      }

      await page.waitForTimeout(500);

      // §6: DOM/result consistency — verify at least one row matches expected tour.
      // With PARTITION_PRICE=0, rows from different tours may appear; only stateKey/townFromKey must match.
      // tourIncValue "0"/"" means "Любой" (no program) — nothing to match, skip the check.
      const expectedTourKey =
        query.tourIncValue && query.tourIncValue !== "0" ? query.tourIncValue : "";
      const expectedStateKey =
        this.mapStateInc(query.destination) ??
        this.mapStateInc(query.country) ?? "";
      const expectedTownFromKey = BAKU_TOWNFROMINC;
      const consistencyIssue = await page.evaluate(
        (expected: { tourKey: string; stateKey: string; townFromKey: string }) => {
          const rows = Array.from(document.querySelectorAll("tr.price_info"));
          if (rows.length === 0) return "no rows";
          const firstRow = rows[0];
          const cls = firstRow.className;
          const stateKey = cls.match(/stateKey-(\d+)/)?.[1] ?? "";
          const townFromKey = cls.match(/townFromKey-(\d+)/)?.[1] ?? "";
          const mismatches: string[] = [];
          // With PARTITION_PRICE=0 rows from several states/programs can be
          // present. Require at least one row with the requested state/town,
          // not necessarily the first row — otherwise a stale leading row
          // rejects an otherwise valid result set.
          if (expected.stateKey) {
            const hasState = rows.some((row) => row.className.match(/stateKey-(\d+)/)?.[1] === expected.stateKey);
            if (!hasState) mismatches.push(`stateKey: expected ${expected.stateKey}, got ${stateKey}`);
          }
          if (expected.townFromKey) {
            const hasTown = rows.some((row) => row.className.match(/townFromKey-(\d+)/)?.[1] === expected.townFromKey);
            if (!hasTown) mismatches.push(`townFromKey: expected ${expected.townFromKey}, got ${townFromKey}`);
          }
          // tourKey: check if ANY row has the expected tour (soft check — with PARTITION_PRICE=0 other tours may be first)
          if (expected.tourKey) {
            const hasTour = rows.some((r) => {
              const m = r.className.match(/tourKey-(\d+)/);
              return m?.[1] === expected.tourKey;
            });
            if (!hasTour) mismatches.push(`tourKey: expected ${expected.tourKey} but no row has it`);
          }
          return mismatches.length > 0 ? mismatches.join("; ") : null;
        },
        { tourKey: expectedTourKey, stateKey: expectedStateKey, townFromKey: expectedTownFromKey },
      );
      if (consistencyIssue) {
        await context.close();
        throw new Error(
          `KOMPAS DOM consistency hard-fail: ${consistencyIssue}. ` +
          `Result would be presented as response to a different query — rejecting.`
        );
      }

      // §NIGHTS-FANOUT: collect the current DOM result set, paginating via the
      // supplier's own pager (span.page → getScript(PRICEPAGE)).
      // (Non-null capture: closures lose the `page` narrowing.)
      const resultPage: Page = page;
      const collectPages = async (maxPages: number): Promise<any[]> => {
        const collected: any[] = [];
        let pageOffers = await this.extractPageOffers(resultPage);
        recordCatalogPage(1, null);
        collected.push(...pageOffers);
        for (let p = 2; p <= maxPages; p++) {
          const hasNextPage = await resultPage.evaluate((targetPage: number) => {
            const spans = document.querySelectorAll(".pager span.page");
            const target = Array.from(spans).find(
              (s) => s.getAttribute("data-page") === String(targetPage),
            );
            if (target) {
              (target as HTMLElement).click();
              return true;
            }
            return false;
          }, p);

          if (!hasNextPage) break;
          await resultPage.waitForTimeout(KompasSupplierAdapter.PAGE_DELAY_MS);
          try {
            await resultPage.waitForSelector("tr.price_info", { timeout: 10_000 });
          } catch { break; }
          await resultPage.waitForTimeout(1_000);
          pageOffers = await this.extractPageOffers(resultPage);
          recordCatalogPage(p, null, p === maxPages);
          collected.push(...pageOffers);
        }
        return collected;
      };

      const allOffers: any[] = [];
      allOffers.push(...(await collectPages(KompasSupplierAdapter.MAX_PAGES)));

      // §NIGHTS-FANOUT: the supplier caps wide result sets at 5000 rows SORTED
      // BY NIGHTS ASCENDING — a country-wide range search (e.g. AE 3..7) then
      // returns only nights-3 rows and flags the payload with «Обработаны не
      // все данные» (verified 2026-10-14: TILL=3 and TILL=7 yield identical
      // 50-page all-nights-3 sets; a city/hotel/program-narrowed query of the
      // same range returns the full 3..7 mix). Re-run the search per night
      // value so every night of the range surfaces. Narrowed queries are left
      // alone — their range already works upstream.
      const fanOutFrom = query.nightsFrom;
      const fanOutTo = query.nightsTo;
      const kqStars = (query as KompasSearchQuery).stars ?? query.starKeys?.["KOMPAS"];
      const fanOutNarrowed = !!(
        query.hotelExternalId ||
        query.tourIncValue ||
        (query as KompasSearchQuery).towns ||
        kqStars
      );
      // pricesResponse is assigned inside the response callback — TS narrows it
      // to null here, so read it through a typed alias (same as the diagnostics
      // block above).
      const lastPricesResponse = pricesResponse as { status: number; len: number; body: string } | null;
      const respBody = lastPricesResponse?.body ?? "";
      const supplierTruncated =
        respBody.includes(KompasSupplierAdapter.TRUNCATION_NOTICE_ESCAPED) ||
        respBody.includes(KompasSupplierAdapter.TRUNCATION_NOTICE_RAW);
      if (
        fanOutFrom &&
        fanOutTo &&
        fanOutTo > fanOutFrom &&
        supplierTruncated &&
        !fanOutNarrowed
      ) {
        // Cap the fan-out: a 3..30 request must not trigger 27 re-submits.
        const fanOutLast = Math.min(
          fanOutTo,
          fanOutFrom + KompasSupplierAdapter.NIGHTS_FANOUT_MAX - 1,
        );
        this.logger.warn(
          `KOMPAS: supplier truncated the nights ${fanOutFrom}..${fanOutTo} range ` +
          `(5000-row cap, sorted by nights asc) — fanning out per night up to ${fanOutLast}`,
        );
        for (let n = fanOutFrom + 1; n <= fanOutLast; n++) {
          try {
            await this.setSamoSelect(resultPage, "NIGHTS_FROM", String(n));
            // The site's own NIGHTS_FROM change handler mirrors the value into
            // NIGHTS_TILL; set it explicitly anyway (idempotent, same value).
            await this.setSamoSelect(resultPage, "NIGHTS_TILL", String(n));
            // Drop the previous result rows so waitForSelector below sees the
            // FRESH set for this night, not the leftover of the prior submit.
            await resultPage.evaluate(() => {
              document.querySelectorAll("tr.price_info").forEach((r) => r.remove());
            });
            const nightEmpty = new Promise<void>((resolve) => {
              pricesEmptyWaiter = resolve;
            });
            await resultPage.evaluate(() => {
              document.getElementById("samo_popup")?.remove();
              document.querySelector<HTMLElement>(".load")?.click();
            });
            const raced = await Promise.race([
              resultPage
                .waitForSelector("tr.price_info", {
                  timeout: KompasSupplierAdapter.FANOUT_ROW_WAIT_MS,
                })
                .then(() => "rows" as const)
                .catch(() => "timeout" as const),
              nightEmpty.then(() => "empty" as const),
            ]);
            pricesEmptyWaiter = null;
            if (raced !== "rows") {
              this.logger.warn(
                `KOMPAS fan-out: no rows for ${n} nights (${raced}) — skipping this night`,
              );
              continue;
            }
            await resultPage.waitForTimeout(1_000);
            const nightOffers = await collectPages(KompasSupplierAdapter.FANOUT_MAX_PAGES);
            allOffers.push(...nightOffers);
            this.logger.log(`KOMPAS fan-out: ${n} nights → ${nightOffers.length} rows`);
          } catch (e) {
            pricesEmptyWaiter = null;
            this.logger.warn(
              `KOMPAS fan-out failed for ${n} nights: ${(e as Error).message} — continuing`,
            );
          }
        }
      }

      await context.close();

      const latencyMs = Date.now() - startTime;
      this.logger.log(`KOMPAS search: ${allOffers.length} raw offers in ${latencyMs}ms`);

      return allOffers.map((raw) => this.normalizeOffer(raw, query));
    } catch (err) {
      // CAPTCHA flow owns its context — do NOT close it here.
      if (err instanceof KompasCaptchaRequiredException) throw err;
      this.logger.error(`KOMPAS search failed: ${(err as Error).message}`);
      if (page) await page.context().close().catch(() => {});
      throw err;
    }
  }

  // ── CAPTCHA Human-in-the-Loop ─────────────────────────────────────

  private async isCaptchaPresent(page: Page): Promise<boolean> {
    try {
      const hasForm = await page.locator("#captchaForm").count().then((c) => c > 0).catch(() => false);
      const hasImg = await page.locator("#icaptcha").count().then((c) => c > 0).catch(() => false);
      if (hasForm && hasImg) return true;
      // Fallback: generic captchaForm name or class
      const generic = await page.evaluate(() => {
        const f = document.querySelector('#captchaForm, form[name="captchaForm"]');
        const img = document.querySelector('#icaptcha, img.captcha-self');
        const fcaptcha = document.querySelector('#fcaptcha, input[name="antibot"]');
        const samoBlock = document.querySelector('.samo-block, .captcha-block, .samo_message');
        return !!(f || img || fcaptcha || samoBlock);
      }).catch(() => false);
      if (generic) return true;
      // Last resort: check if page title/body contains captcha keywords
      const bodyCheck = await page.evaluate(() => {
        const text = document.body?.innerText?.toLowerCase() ?? "";
        return text.includes("captcha") || text.includes("капча") || text.includes("проверка на робота") || text.includes("подтвердите, что вы не робот");
      }).catch(() => false);
      return bodyCheck;
    } catch {
      return false;
    }
  }

  private async getCaptchaImageSrc(page: Page): Promise<string | null> {
    try {
      const src = await page.locator("#icaptcha").getAttribute("src").catch(() => null);
      if (src && src.startsWith("data:image/")) return src;
      // Fallback: evaluate directly
      const fallback = await page.evaluate(() => {
        const el = document.querySelector("#icaptcha") as HTMLImageElement | null;
        if (!el) return null;
        const s = el.getAttribute("src") || el.src || null;
        return s;
      }).catch(() => null);
      if (fallback && fallback.startsWith("data:image/")) return fallback;
      return null;
    } catch {
      return null;
    }
  }

  private inferMimeType(dataUri: string): string {
    const m = dataUri.match(/^data:([^;]+);base64,/);
    return m?.[1] ?? "image/jpeg";
  }

  private async createCaptchaChallengeAndThrow(
    page: Page,
    context: BrowserContext,
    operation: "search" | "priceCalendar" | "refreshPrice" | "refreshAvailability" | "getOffer",
    originalQuery: SupplierSearchQuery | PriceCalendarQuery | SupplierOfferRef,
  ): Promise<never> {
    const src = await this.getCaptchaImageSrc(page);
    if (!src) {
      throw new Error("KOMPAS CAPTCHA detected but #icaptcha src is missing or not data:image — cannot present to user");
    }
    if (!this.captchaStore) {
      throw new Error("KompasCaptchaStore not injected — cannot create human-in-the-loop challenge");
    }
    const ch = this.captchaStore.create({
      supplier: "KOMPAS",
      operation,
      originalQuery,
      context,
      page,
      captchaImage: src,
      mimeType: this.inferMimeType(src),
    });
    throw new KompasCaptchaRequiredException(ch.challengeId, src, ch.mimeType);
  }

  // ── CAPTCHA OCR Auto-Solve (ported from Summertour, same SAMO engine) ──
  //
  // Best-effort unattended solve: capture the SAMO digit captcha, OCR it with
  // scripts/kompas-captcha-ocr.py (ddddocr), POST one guess, retry on rotation.
  // Runs BEFORE the human-in-the-loop path — on failure we fall back to
  // createCaptchaChallengeAndThrow so the modal flow still works.

  /** Rounds to attempt (fresh image each rejection). */
  private static readonly CAPTCHA_SOLVE_ROUNDS = () =>
    Number(process.env.KOMPAS_CAPTCHA_SOLVE_ROUNDS ?? "") || 4;

  /**
   * Try to auto-solve the SAMO captcha on the CURRENT page (same context).
   * Returns true when the challenge is cleared; false → caller falls back to
   * human-in-the-loop. Never throws.
   */
  private async autoSolveCaptcha(page: Page): Promise<boolean> {
    const rounds = KompasSupplierAdapter.CAPTCHA_SOLVE_ROUNDS();
    try {
      for (let round = 1; round <= rounds; round++) {
        if (!(await this.isCaptchaPresent(page))) return true; // already clear
        let dataUri = await this.getCaptchaImageSrc(page);
        if (!dataUri) dataUri = await this.captureCaptchaImage(page);
        if (!dataUri) {
          this.logger.warn(`[Kompas captcha] auto-solve round ${round}: image unavailable`);
          break;
        }
        const file = this.dataUriToTempFile(dataUri);
        if (!file) break;
        const candidates = await this.ocrCaptcha(file);
        if (candidates.length === 0) {
          this.logger.warn(`[Kompas captcha] auto-solve round ${round}: OCR returned nothing`);
          break;
        }
        const guess = candidates[0];
        this.logger.log(`[Kompas captcha] auto-solve round ${round}/${rounds} guess=${guess}`);
        const posted = await this.postCaptchaAnswerInline(page, guess);
        if (!posted) {
          this.logger.warn(`[Kompas captcha] auto-solve round ${round}: POST failed`);
          break;
        }
        await page.waitForTimeout(1_500);
        if (!(await this.isCaptchaPresent(page))) {
          this.logger.log(`[Kompas captcha] auto-solved round ${round}/${rounds} guess=${guess}`);
          return true;
        }
        this.logger.log(`[Kompas captcha] guess ${guess} rejected — code rotated`);
      }
    } catch (err) {
      this.logger.warn(`Kompas auto captcha solve failed: ${(err as Error).message}`);
    }
    return false;
  }

  /**
   * Checkpoint helper: attempt OCR auto-solve; on failure throw the
   * human-in-the-loop challenge (existing behaviour preserved).
   */
  private async autoSolveCaptchaOrThrow(
    page: Page,
    context: BrowserContext,
    operation: "search" | "priceCalendar" | "refreshPrice" | "refreshAvailability" | "getOffer",
    originalQuery: SupplierSearchQuery | PriceCalendarQuery | SupplierOfferRef,
  ): Promise<void> {
    const solved = await this.autoSolveCaptcha(page);
    if (solved) return;
    await this.createCaptchaChallengeAndThrow(page, context, operation, originalQuery);
  }

  /** Fill #fcaptcha + submit #captchaForm inline (page-based, no store). */
  private async postCaptchaAnswerInline(page: Page, answer: string): Promise<boolean> {
    try {
      const fcaptcha = page.locator("#fcaptcha");
      if ((await fcaptcha.count()) > 0) {
        await fcaptcha.fill(answer);
      } else {
        const alt = page.locator('input[name="fcaptcha"], input[name="captcha"], input[name="antibot"]');
        if ((await alt.count()) === 0) return false;
        await alt.first().fill(answer);
      }
      const submitted = await page
        .evaluate(() => {
          const form = document.querySelector("#captchaForm") as HTMLFormElement | null;
          if (form) {
            const ev = new Event("submit", { bubbles: true, cancelable: true });
            const notCancelled = form.dispatchEvent(ev);
            if (notCancelled) form.submit();
            return true;
          }
          const btn = document.querySelector(
            '#captchaForm button[type="submit"], #captchaForm input[type="submit"]',
          ) as HTMLElement | null;
          if (btn) {
            btn.click();
            return true;
          }
          return false;
        })
        .catch(() => false);
      if (!submitted) {
        const btn = page.locator('#captchaForm button[type="submit"], #captchaForm input[type="submit"]');
        if ((await btn.count()) === 0) return false;
        await btn.first().click({ force: true });
      }
      await page.waitForTimeout(500);
      return true;
    } catch {
      return false;
    }
  }

  /** Screenshot #icaptcha as a data URI when its src is not directly usable. */
  private async captureCaptchaImage(page: Page): Promise<string | null> {
    try {
      const el = page.locator("#icaptcha");
      if ((await el.count()) === 0) return null;
      const buf = await el.first().screenshot({ type: "png" });
      return `data:image/png;base64,${buf.toString("base64")}`;
    } catch {
      return null;
    }
  }

  /** OCR candidates via backend/scripts/kompas-captcha-ocr.py (ddddocr). */
  private ocrCaptcha(imagePath: string): Promise<string[]> {
    const script = path.resolve(process.cwd(), "scripts", "kompas-captcha-ocr.py");
    if (!fs.existsSync(script)) return Promise.resolve([]);
    const python = process.env.CAPTCHA_OCR_PYTHON || "python";
    return new Promise((resolve) => {
      execFile(python, [script, imagePath], { timeout: 60_000, windowsHide: true }, (err, stdout) => {
        if (err) {
          this.logger.warn(`Kompas OCR helper failed: ${err.message}`);
          resolve([]);
          return;
        }
        const candidates = (stdout || "")
          .split(/\r?\n/)
          .map((s) => s.replace(/[^0-9]/g, ""))
          .filter((s) => s.length >= 1 && s.length <= 6);
        resolve([...new Set(candidates)]);
      });
    });
  }

  /** Decode a captcha data URI into a temp file for the OCR helper. */
  private dataUriToTempFile(dataUri: string): string | null {
    const m = dataUri.match(/^data:([^;]+);base64,([\s\S]+)$/);
    if (!m) return null;
    try {
      const ext = m[1].includes("png") ? "png" : m[1].includes("gif") ? "gif" : "jpg";
      const file = path.resolve(process.cwd(), `.kompas-captcha-auto.${ext}`);
      fs.writeFileSync(file, Buffer.from(m[2], "base64"));
      return file;
    } catch {
      return null;
    }
  }

  /**
   * Submit CAPTCHA answer in the SAME browser context/page.
   * Fills #fcaptcha and submits #captchaForm via real KOMPAS mechanism.
   * Does NOT close the page/context — caller owns lifecycle via store.
   */
  async submitCaptchaAnswer(challengeId: string, answer: string): Promise<{ status: string; newImage?: string }> {
    const ch = this.captchaStore?.get(challengeId);
    if (!ch) return { status: "EXPIRED" };
    if (ch.expiresAt.getTime() < Date.now()) {
      ch.status = "EXPIRED";
      return { status: "EXPIRED" };
    }
    if (!ch.page || ch.page.isClosed()) {
      ch.status = "SESSION_LOST";
      return { status: "SESSION_LOST" };
    }
    ch.status = "SUBMITTING";
    this.logger.log(JSON.stringify({ event: "KOMPAS_CAPTCHA_SUBMIT_STARTED", challengeId, operation: ch.operation }));
    const page = ch.page;
    try {
      // Fill #fcaptcha
      const fcaptcha = page.locator("#fcaptcha");
      if (await fcaptcha.count() === 0) {
        // Fallback: generic
        const alt = page.locator('input[name="fcaptcha"], input[name="captcha"]');
        if (await alt.count() > 0) {
          await alt.first().fill(answer);
        } else {
          ch.status = "KOMPAS_ERROR";
          return { status: "KOMPAS_ERROR" };
        }
      } else {
        await fcaptcha.fill(answer);
      }

      // Submit #captchaForm via real mechanism.
      // Prefer form.submit() to ensure SAMO handlers fire.
      const submitted = await page.evaluate(() => {
        const form = document.querySelector("#captchaForm") as HTMLFormElement | null;
        if (form) {
          // Trigger submit event so KOMPAS JS can handle it
          const ev = new Event("submit", { bubbles: true, cancelable: true });
          const notCancelled = form.dispatchEvent(ev);
          // If not prevented, submit normally
          if (notCancelled) form.submit();
          return true;
        }
        const btn = document.querySelector('#captchaForm button[type="submit"], #captchaForm input[type="submit"]') as HTMLElement | null;
        if (btn) {
          btn.click();
          return true;
        }
        return false;
      }).catch(() => false);

      if (!submitted) {
        // Try clicking submit button via locator
        const btn = page.locator('#captchaForm button[type="submit"], #captchaForm input[type="submit"]');
        if (await btn.count() > 0) {
          await btn.first().click({ force: true });
        }
      }

      // Wait for KOMPAS response: either captcha gone or samo.showCaptchaError or new image
      await page.waitForTimeout(500);
      // Wait for either price_info or captcha re-appears or error
      try {
        await page.waitForFunction(
          () => {
            const hasCaptcha = !!document.querySelector("#captchaForm") && !!document.querySelector("#icaptcha");
            const hasPrices = document.querySelectorAll("tr.price_info").length > 0;
            const hasError = !!document.querySelector(".captcha-error, #captchaError, [class*='captcha-error']");
            // Also check samo state
            const samoReady = (window as any).samo && (window as any).samo.page_ready === true;
            return hasPrices || !hasCaptcha || hasError || samoReady;
          },
          { timeout: 15_000 },
        );
      } catch {}

      await page.waitForTimeout(500);

      // Determine result
      const stillCaptcha = await this.isCaptchaPresent(page);
      if (!stillCaptcha) {
        // Check if there is an explicit error message via samo.showCaptchaError path
        const hasError = await page.evaluate(() => {
          const el = document.querySelector(".captcha-error, #captchaError, [class*='captcha-error']");
          if (el && el.textContent && el.textContent.trim().length > 0) return true;
          // Check if page still shows same captcha form due to invalid
          return false;
        }).catch(() => false);
        if (hasError) {
          ch.status = "INVALID_ANSWER";
          const newImg = await this.getCaptchaImageSrc(page);
          this.logger.log(JSON.stringify({ event: "KOMPAS_CAPTCHA_INVALID", challengeId }));
          return { status: "INVALID_ANSWER", newImage: newImg ?? undefined };
        }
        ch.status = "SUCCESS";
        this.logger.log(JSON.stringify({ event: "KOMPAS_CAPTCHA_SUCCESS", challengeId, operation: ch.operation }));
        return { status: "SUCCESS" };
      }

      // Still captcha -> either invalid answer (new image) or same image (error)
      const newImg = await this.getCaptchaImageSrc(page);
      if (newImg && newImg !== ch.captchaImage) {
        // New image indicates KOMPAS issued a fresh challenge (common after invalid)
        this.captchaStore?.updateImage(challengeId, newImg, this.inferMimeType(newImg));
        ch.status = "INVALID_ANSWER";
        this.logger.log(JSON.stringify({ event: "KOMPAS_CAPTCHA_INVALID", challengeId }));
        return { status: "INVALID_ANSWER", newImage: newImg };
      }

      // Same image still present — likely invalid without new image, or not yet refreshed
      ch.status = "INVALID_ANSWER";
      this.logger.log(JSON.stringify({ event: "KOMPAS_CAPTCHA_INVALID", challengeId }));
      return { status: "INVALID_ANSWER", newImage: newImg ?? undefined };
    } catch (err) {
      const msg = (err as Error).message;
      this.logger.error(`submitCaptchaAnswer failed challengeId=${challengeId}: ${msg}`);
      // Distinguish session lost
      if (page.isClosed()) {
        ch.status = "SESSION_LOST";
        return { status: "SESSION_LOST" };
      }
      ch.status = "KOMPAS_ERROR";
      return { status: "KOMPAS_ERROR" };
    }
  }

  async refreshCaptchaImage(challengeId: string): Promise<{ status: string; newImage?: string }> {
    const ch = this.captchaStore?.get(challengeId);
    if (!ch) return { status: "EXPIRED" };
    if (ch.expiresAt.getTime() < Date.now()) {
      ch.status = "EXPIRED";
      return { status: "EXPIRED" };
    }
    if (!ch.page || ch.page.isClosed()) {
      ch.status = "SESSION_LOST";
      return { status: "SESSION_LOST" };
    }
    const page = ch.page;
    try {
      const oldSrc = ch.captchaImage;
      // Trigger KOMPAS refresh: click #recaptcha or evaluate samo.captchaRefreshUrl
      const refreshed = await page.evaluate(() => {
        const recaptcha = document.querySelector("#recaptcha") as HTMLElement | null;
        if (recaptcha) {
          recaptcha.click();
          return "recaptcha-click";
        }
        const samo = (window as any).samo;
        if (samo && samo.captchaRefreshUrl) {
          // KOMPAS expects a GET to refreshUrl which returns new base64
          // But clicking the image or link usually triggers fetch. Try to call a known handler.
          const img = document.querySelector("#icaptcha") as HTMLImageElement | null;
          if (img) img.click();
          return "samo-click";
        }
        return "no-op";
      }).catch(() => "error");

      // Wait for image src to change
      try {
        await page.waitForFunction(
          (old) => {
            const el = document.querySelector("#icaptcha") as HTMLImageElement | null;
            return !!el && el.src !== old && el.src.startsWith("data:image/");
          },
          oldSrc,
          { timeout: 10_000 },
        );
      } catch {}

      await page.waitForTimeout(800);
      const newSrc = await this.getCaptchaImageSrc(page);
      if (newSrc && newSrc !== oldSrc) {
        this.captchaStore?.updateImage(challengeId, newSrc, this.inferMimeType(newSrc));
        this.logger.log(JSON.stringify({ event: "KOMPAS_CAPTCHA_REFRESHED", challengeId }));
        return { status: "WAITING_FOR_USER", newImage: newSrc };
      }
      // Even if same, return current
      const current = newSrc ?? oldSrc;
      this.captchaStore?.updateImage(challengeId, current, this.inferMimeType(current));
      return { status: "WAITING_FOR_USER", newImage: current };
    } catch (err) {
      this.logger.error(`refreshCaptchaImage failed ${challengeId}: ${(err as Error).message}`);
      return { status: "KOMPAS_ERROR" };
    }
  }

  /** Resume original operation after successful CAPTCHA using SAME page/context. */
  async resumeOperationAfterCaptcha(challengeId: string): Promise<SupplierOffer[] | PriceCalendarResult | SupplierPriceSnapshot | SupplierAvailabilitySnapshot | SupplierOfferDetail> {
    const ch = this.captchaStore?.get(challengeId);
    if (!ch) throw new Error("EXPIRED");
    if (ch.page.isClosed()) {
      ch.status = "SESSION_LOST";
      throw new Error("SESSION_LOST");
    }

    const op = ch.operation;
    const query = ch.originalQuery;
    const page = ch.page;

    // After success, the page should have prices or be ready to re-run logic.
    // We reuse the page: for search/priceCalendar we will attempt to extract offers.
    // For simplicity, we delegate to a helper that waits for price_info and extracts.
    this.logger.log(JSON.stringify({ event: "KOMPAS_CAPTCHA_RESUME", challengeId, operation: op }));

    if (op === "search") {
      const q = query as SupplierSearchQuery;
      // Try to wait for prices after captcha solve — KOMPAS often stays on same page with results.
      try {
        await page.waitForSelector("tr.price_info", { timeout: 20_000 });
      } catch {
        // If not found, try to re-trigger search by clicking .load again (same page already configured)
        const btn = await page.$(".load");
        if (btn) {
          await btn.click({ force: true });
          await page.waitForSelector("tr.price_info", { timeout: 20_000 }).catch(() => {});
        }
      }
      const offers = await this.extractPageOffers(page);
      // Handle pagination as in search — but we already have page, reuse logic
      const all: any[] = [...offers];
      for (let p = 2; p <= KompasSupplierAdapter.MAX_PAGES; p++) {
        const hasNext = await page.evaluate((tp: number) => {
          const spans = document.querySelectorAll(".pager span.page");
          const target = Array.from(spans).find((s) => s.getAttribute("data-page") === String(tp));
          if (target) { (target as HTMLElement).click(); return true; }
          return false;
        }, p);
        if (!hasNext) break;
        await page.waitForTimeout(KompasSupplierAdapter.PAGE_DELAY_MS);
        try { await page.waitForSelector("tr.price_info", { timeout: 10_000 }); } catch { break; }
        await page.waitForTimeout(500);
        const pg = await this.extractPageOffers(page);
        all.push(...pg);
      }
      return all.map((raw) => this.normalizeOffer(raw, q));
    }

    if (op === "priceCalendar") {
      const q = query as PriceCalendarQuery;
      // For calendar, we need to re-run the window loop using SAME page — we cannot call this.search (creates new page).
      // Instead we run a simplified calendar fetch using the current page as base for each window.
      // To keep store ownership correct, we will run getPriceCalendar logic but bypass per-window new page creation
      // by calling a helper that uses the provided page for the first window and creates fresh contexts for rest.
      // Simpler: close this captcha page's context is NOT closed yet; we will run the original getPriceCalendar
      // but reuse the already-solved session by copying cookies? However probe showed new context gets new SAMO session.
      // So we must run calendar windows sequentially reusing the SAME context/page where possible.
      // We'll implement: for each window, navigate/apply filters on the SAME page (instead of new context per window) after first.
      return this.getPriceCalendarSameContext(page, page.context(), q);
    }

    if (op === "refreshPrice") {
      const ref = query as SupplierOfferRef;
      // After captcha success, re-run refreshPrice logic using same page
      // Build query from ref.searchContext
      const q: SupplierSearchQuery = {
        country: (ref.searchContext as any).country,
        departureCity: (ref.searchContext as any).departureCity,
        destination: (ref.searchContext as any).destination,
        adults: (ref.searchContext as any).adults,
        children: (ref.searchContext as any).children,
        childAges: (ref.searchContext as any).childAges,
        hotel: (ref.searchContext as any).hotel,
        hotelExternalId: (ref.searchContext as any).hotelExternalId,
        room: (ref.searchContext as any).room,
        meal: (ref.searchContext as any).meal,
        nightsFrom: (ref.searchContext as any).nightsFrom,
        nightsTo: (ref.searchContext as any).nightsTo,
        departureDateFrom: (ref.searchContext as any).departureDateFrom,
        departureDateTo: (ref.searchContext as any).departureDateTo,
        tourIncValue: (ref.searchContext as any).tourIncValue,
        tourIncName: (ref.searchContext as any).tourIncName,
        // §TOWNS: re-check must run in the same city context as the original
        // search, otherwise it re-searches the whole country.
        towns: (ref.searchContext as any).towns,
      };
      const offers = await this.searchWithPage(page, q);
      const match = this.matchOffer(offers, ref);
      if (match) return match.price;
      // §5.5: no synthetic zero snapshot after CAPTCHA resume either.
      priceUnavailable(`KOMPAS offer ${ref.externalOfferId} not found after CAPTCHA resume`);
    }

    throw new Error(`Unsupported resume operation: ${op}`);
  }

  /**
   * Helper: run a search using a provided Page (same context) instead of creating a new one.
   * Used for resume after CAPTCHA.
   */
  private async searchWithPage(page: Page, query: SupplierSearchQuery): Promise<SupplierOffer[]> {
    // This is a lightweight variant that assumes TOWNFROMINC/STATEINC already set on page
    // but re-applies dates and clicks search. For full correctness we reuse the same
    // filter-setting logic but without creating a new context.
    await page.waitForTimeout(500);
    // §AZN: same AZN request as search() — the resumed page keeps its own
    // form, so set the currency control before the re-submit (quiet: the
    // form may lack it, and the direct-PRICES fallback below carries CURRENCY
    // explicitly anyway).
    await this.setSamoSelect(page, "CURRENCY", KOMPAS_CURRENCY_INC, true);
    // Re-apply dates if present
    if (query.departureDateFrom && query.departureDateTo) {
      const begDate = this.isoToSamodate(query.departureDateFrom);
      const endDate = this.isoToSamodate(query.departureDateTo);
      await page.evaluate(({ beg, end }: { beg: string; end: string }) => {
        for (const [name, val] of [["CHECKIN_BEG", beg], ["CHECKIN_END", end]]) {
          const input = document.querySelector(`input[name=${name}]`) as HTMLInputElement | null;
          if (input) {
            input.value = val;
            input.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }
      }, { beg: begDate, end: endDate });
    }
    // Click search if button exists
    const btn = await page.$(".load");
    if (btn) {
      await btn.click({ force: true });
      try { await page.waitForSelector("tr.price_info", { timeout: 20_000 }); } catch {}
      await page.waitForTimeout(500);
      const rows = await this.extractPageOffers(page);
      return rows.map((r) => this.normalizeOffer(r, query));
    }
    // Fallback: try direct PRICES fetch via page.goto with same session (keeps cookies)
    const routeDates = query.departureDateFrom && query.departureDateTo
      ? { beg: query.departureDateFrom.replace(/-/g, ""), end: query.departureDateTo.replace(/-/g, "") }
      : null;
    let pricesUrl = `${this.baseUrl}/search_tour?samo_action=PRICES`;
    if (routeDates) pricesUrl += `&CHECKIN_BEG=${routeDates.beg}&CHECKIN_END=${routeDates.end}`;
    pricesUrl += `&FREIGHT=1&FILTER=1`;
    // §AZN: this branch bypasses the form, so the currency is explicit here.
    pricesUrl += `&CURRENCY=${KOMPAS_CURRENCY_INC}`;
    // Keep the program scope: without TOURINC the URL falls back to the
    // form's default program — generic searches must stay TOURINC=0.
    pricesUrl += `&TOURINC=${query.tourIncValue || "0"}`;
    if (query.hotelExternalId) pricesUrl += `&HOTELS=${query.hotelExternalId}&HOTELS_ANY=0`;
    await page.goto(pricesUrl, { waitUntil: "networkidle", timeout: 30_000 }).catch(() => {});
    try { await page.waitForSelector("tr.price_info", { timeout: 15_000 }); } catch {}
    const rows = await this.extractPageOffers(page);
    return rows.map((r) => this.normalizeOffer(r, query));
  }

  private async getPriceCalendarSameContext(page: Page, context: BrowserContext, query: PriceCalendarQuery): Promise<PriceCalendarResult> {
    const now = new Date();
    const windows = this.generateCalendarWindows(query.dateFrom, query.dateTo);
    const baseSearch: SupplierSearchQuery = {
      adults: query.adults,
      children: query.children,
      childAges: query.childAges,
      hotel: query.hotel,
      hotelExternalId: query.hotelExternalId,
      room: query.room,
      meal: query.meal,
      nightsFrom: query.nights,
      nightsTo: query.nights,
      departureDateFrom: query.dateFrom,
      departureDateTo: query.dateTo,
      // §TOWNS: keep the city/resort filter across calendar windows.
      towns: (query as PriceCalendarQuery & { towns?: string }).towns,
      destination: query.destination ?? this.deriveCountryFromTourIncName(query.tourIncName) ?? this.deriveCountryFromTourIncName(query.tourIncNames?.[0]) ?? undefined,
    };
    const programs = (query.tourIncValues?.length ?? 0) > 0
      ? query.tourIncValues!.map((v, i) => ({ value: v, name: query.tourIncNames?.[i] }))
      : query.tourIncValue ? [{ value: query.tourIncValue, name: query.tourIncName }] : [];
    const collected: SupplierOffer[] = [];
    let totalScanned = 0;
    // Reuse SAME page for all windows after captcha solve — navigate fresh per window but keep session.
    for (const window of windows) {
      if (programs.length > 0) {
        for (const program of programs) {
          try {
            const offers = await this.searchReusePage(page, { ...baseSearch, departureDateFrom: window.from, departureDateTo: window.to, tourIncValue: program.value, tourIncName: program.name });
            collected.push(...offers);
            totalScanned += offers.length;
          } catch (err) {
            if ((err as Error).message.includes("CAPTCHA_REQUIRED") || (err as Error).name === "KompasCaptchaRequiredException") throw err;
            this.logger.warn(`window ${window.from}→${window.to} program ${program.value} failed: ${(err as Error).message}`);
          }
        }
      } else {
        try {
          const offers = await this.searchReusePage(page, { ...baseSearch, departureDateFrom: window.from, departureDateTo: window.to });
          collected.push(...offers);
          totalScanned += offers.length;
        } catch (err) {
          if ((err as Error).message.includes("CAPTCHA_REQUIRED") || (err as Error).name === "KompasCaptchaRequiredException") throw err;
          this.logger.warn(`window ${window.from}→${window.to} failed: ${(err as Error).message}`);
        }
      }
    }
    // Deduplicate + build entries (same as getPriceCalendar tail)
    let filtered = collected;
    if (query.hotel) {
      const norm = (s: string) => s.toLowerCase().replace(/\s*\r?\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
      const h = norm(query.hotel);
      filtered = collected.filter((o) => (o.hotel && norm(o.hotel).includes(h)) || (query.hotelExternalId != null && o.hotelExternalId === query.hotelExternalId));
    }
    const deduped = this.deduplicateCalendarOffers(filtered);
    const dateMap = new Map<string, SupplierOffer[]>();
    for (const offer of deduped) {
      const list = dateMap.get(offer.departureDate) || [];
      list.push(offer);
      dateMap.set(offer.departureDate, list);
    }
    const allDates: string[] = [];
    const current = new Date(query.dateFrom);
    const end = new Date(query.dateTo);
    while (current <= end) { allDates.push(this.formatDate(current)); current.setDate(current.getDate() + 1); }
    const entries: PriceCalendarEntry[] = [];
    for (const date of allDates) {
      const dateOffers = dateMap.get(date);
      if (dateOffers && dateOffers.length > 0) {
        const sorted = dateOffers.sort((a, b) => a.price.amount - b.price.amount);
        const best = sorted[0];
        entries.push({
          date,
          price: best.price.amount,
          currency: best.price.currency,
          availability: best.availability,
          offerCount: dateOffers.length,
          offers: sorted.map((o) => ({
            tourIncValue: (o.rawMetadata?.tourIncValue as string) ?? "",
            tourIncName: (o.rawMetadata?.tourIncName as string) ?? undefined,
            externalOfferId: o.externalOfferId,
            externalClaim: o.externalClaim,
            hotel: o.hotel,
            hotelExternalId: o.hotelExternalId,
            departureDate: o.departureDate,
            nights: o.nights,
            room: o.room,
            meal: o.meal,
            adults: o.adults,
            children: o.children,
            childAges: o.childAges,
            availability: o.availability,
            price: o.price.amount,
            currency: o.price.currency,
            transport: o.transport,
            oneWay: /no return|без обратного/i.test((o.rawMetadata?.tourIncName as string) ?? ""),
          })),
          bestOfferRef: {
            supplierCode: this.code,
            externalOfferId: best.externalOfferId,
            externalClaim: best.externalClaim,
            searchContext: {
              adults: query.adults,
              children: query.children,
              childAges: query.childAges,
              hotel: query.hotel,
              hotelExternalId: query.hotelExternalId,
              room: query.room,
              meal: query.meal,
              nightsFrom: query.nights,
              nightsTo: query.nights,
              tourIncValue: (best.rawMetadata?.tourIncValue as string) ?? query.tourIncValue,
              tourIncName: (best.rawMetadata?.tourIncName as string) ?? query.tourIncName,
              destination: query.destination,
              country: query.destination,
              towns: (query as { towns?: string }).towns,
            },
          },
        });
      } else {
        entries.push({ date, price: null, currency: null, availability: "NOT_AVAILABLE", offerCount: 0, absenceCode: "SUPPLIER_NO_RESULT", absenceText: "Цена не получена — KOMPAS не предоставил предложение на эту дату" });
      }
    }
    entries.sort((a, b) => a.date.localeCompare(b.date));
    return { supplierCode: this.code, contextHash: JSON.stringify({ hotel: query.hotel, room: query.room, meal: query.meal, adults: query.adults, children: query.children, nights: query.nights }), entries, dateFrom: query.dateFrom, dateTo: query.dateTo, fetchedAt: now, expiresAt: new Date(now.getTime() + 5 * 60 * 1000), totalOffersScanned: totalScanned };
  }

  private async searchReusePage(page: Page, query: SupplierSearchQuery): Promise<SupplierOffer[]> {
    // Navigate fresh search_tour on SAME page/context to keep SAMO session (captcha already passed)
    await page.goto(`${this.baseUrl}/search_tour`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForFunction(() => typeof (window as any).samo !== "undefined" && (window as any).samo.page_ready === true, { timeout: 15_000 });
    await page.evaluate(() => { document.getElementById("samo_popup")?.remove(); document.getElementById("samo_popup_mini")?.remove(); });
    // §AZN: ask for AZN on the reuse/calendar/refresh path too (form control;
    // the interceptor below guarantees it on the wire).
    await this.setSamoSelect(page, "CURRENCY", KOMPAS_CURRENCY_INC, true);
    await this.setSamoSelect(page, "TOWNFROMINC", BAKU_TOWNFROMINC);
    await page.waitForTimeout(500);
    const stateId =
      this.mapStateInc(query.destination) ??
      this.mapStateInc(query.country);
    if (stateId) {
      await this.setSamoSelect(page, "STATEINC", stateId);
      await page.waitForTimeout(500);
      const cur = await page.evaluate(() => (document.querySelector("select[name=TOWNFROMINC]") as HTMLSelectElement | null)?.value ?? "");
      if (cur !== BAKU_TOWNFROMINC) {
        await this.setSamoSelect(page, "TOWNFROMINC", BAKU_TOWNFROMINC);
        await page.waitForTimeout(500);
        await this.setSamoSelect(page, "STATEINC", stateId);
        await page.waitForTimeout(500);
      }
    }
    if (query.tourIncValue) {
      await page.evaluate((val: string) => {
        const sel = document.querySelector("select[name=TOURINC]") as HTMLSelectElement | null;
        if (sel) { sel.value = val; sel.dispatchEvent(new Event("change", { bubbles: true })); }
      }, query.tourIncValue);
      await page.waitForTimeout(KompasSupplierAdapter.TOURINC_DELAY_MS);
    } else {
      // «Любой»: same as search() — the fresh form defaults to a concrete
      // program, force TOURINC=0 so the window is country/hotel-wide.
      await page.evaluate(() => {
        const sel = document.querySelector("select[name=TOURINC]") as HTMLSelectElement | null;
        if (sel && sel.value !== "0") {
          sel.value = "0";
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
      await page.waitForTimeout(KompasSupplierAdapter.TOURINC_DELAY_MS);
    }
    if (query.nightsFrom) await this.setSamoSelect(page, "NIGHTS_FROM", String(query.nightsFrom));
    if (query.nightsTo) await this.setSamoSelect(page, "NIGHTS_TILL", String(query.nightsTo));
    if (query.adults) await this.setSamoSelect(page, "ADULT", String(query.adults));
    if (query.children !== undefined) await this.setSamoSelect(page, "CHILD", String(query.children));
    const ages = query.childAges ?? [];
    if (ages.length >= 1) await this.setSamoSelect(page, "AGE1", String(ages[0]));
    if (ages.length >= 2) await this.setSamoSelect(page, "AGE2", String(ages[1]));
    if (ages.length >= 3) await this.setSamoSelect(page, "AGE3", String(ages[2]));
    const kq = query as KompasSearchQuery;
    // §STARS: hotel category — aggregator-resolved native ids (starKeys).
    const starsVal = kq.stars ?? query.starKeys?.["KOMPAS"];
    if (starsVal) await this.setSamoSelect(page, "STARS", starsVal);
    if (kq.towns) await this.setSamoSelect(page, "TOWNS", kq.towns, true);
    if (kq.freightType) await this.setSamoSelect(page, "FREIGHTTYPE", kq.freightType);
    if (kq.hotelTypes) await this.setSamoSelect(page, "HOTELTYPES", kq.hotelTypes);
    let hotelFilterApplied = false;
    if (query.hotelExternalId) {
      hotelFilterApplied = await page.evaluate((id: string) => {
        const sel = document.querySelector('input[name=HOTELS_SEL]') as HTMLInputElement | null;
        if (sel && !sel.checked) sel.click();
        const any = document.querySelector('input[name=HOTELS_ANY]') as HTMLInputElement | null;
        if (any && any.checked) any.click();
        const cb = document.querySelector(`#hotel${id}`) as HTMLInputElement | null;
        if (cb && !cb.checked) { cb.click(); return true; }
        return cb?.checked ?? false;
      }, query.hotelExternalId);
      await page.waitForTimeout(800);
    }
    if (query.departureDateFrom && query.departureDateTo) {
      const begDate = this.isoToSamodate(query.departureDateFrom);
      const endDate = this.isoToSamodate(query.departureDateTo);
      await page.evaluate(({ beg, end }: { beg: string; end: string }) => {
        for (const [name, val] of [["CHECKIN_BEG", beg], ["CHECKIN_END", end]]) {
          const input = document.querySelector(`input[name=${name}]`) as HTMLInputElement | null;
          if (input) { input.value = val; input.dispatchEvent(new Event("change", { bubbles: true })); }
        }
      }, { beg: begDate, end: endDate });
    }
    const routeDates = query.departureDateFrom && query.departureDateTo ? { beg: query.departureDateFrom.replace(/-/g, ""), end: query.departureDateTo.replace(/-/g, "") } : null;
    // Use page.route for this page instance (must unroute after)
    await page.route("**samo_action=PRICES**", (route) => {
      let url = route.request().url();
      if (!hotelFilterApplied) url = url.replace(/HOTELS=\d+&?/g, "").replace(/HOTELS_ANY=\d+&?/g, "");
      // «Любой»: network-layer guarantee (see the main search() interceptor).
      if (!query.tourIncValue) {
        url = /TOURINC=/.test(url)
          ? url.replace(/TOURINC=[^&]*/g, "TOURINC=0")
          : `${url}&TOURINC=0`;
      }
      // §TOWNS: city/resort network-level filter (verified supplier capture).
      if (kq.towns) {
        url = url.replace(/TOWNS=[^&]*/g, `TOWNS=${kq.towns}`).replace(/TOWNS_ANY=\d+/g, "TOWNS_ANY=0");
      }
      // §STARS: hotel-category network-level filter (starKeys / kq.stars).
      if (starsVal) {
        url = /STARS=/.test(url)
          ? url.replace(/STARS=[^&]*/g, `STARS=${starsVal}`)
          : `${url}&STARS=${starsVal}`;
        url = /STARS_ANY=/.test(url)
          ? url.replace(/STARS_ANY=\d+/g, "STARS_ANY=0")
          : `${url}&STARS_ANY=0`;
      }
      // §AGES: same confirmed canonical mapping as the main search() route —
      // the reuse/refresh path must not lose multi-child ages either.
      url = applyKompasAgesParam(url, query.childAges ?? []);
      // §AZN: same currency guarantee as the main search() interceptor.
      url = applyKompasCurrencyParam(url);
      if (routeDates) url = url.replace(/CHECKIN_BEG=\d*/g, `CHECKIN_BEG=${routeDates.beg}`).replace(/CHECKIN_END=\d*/g, `CHECKIN_END=${routeDates.end}`);
if (query.nightsFrom !== undefined && query.nightsFrom !== null) url = /NIGHTS_FROM=/.test(url) ? url.replace(/NIGHTS_FROM=\d*/g, `NIGHTS_FROM=${query.nightsFrom}`) : `${url}&NIGHTS_FROM=${query.nightsFrom}`;
if (query.nightsTo !== undefined && query.nightsTo !== null) url = /NIGHTS_TILL=/.test(url) ? url.replace(/NIGHTS_TILL=\d*/g, `NIGHTS_TILL=${query.nightsTo}`) : `${url}&NIGHTS_TILL=${query.nightsTo}`;
      if (!url.includes("FREIGHT=")) url += "&FREIGHT=1"; else url = url.replace(/FREIGHT=\d+/g, "FREIGHT=1");
      if (!url.includes("FILTER=")) url += "&FILTER=1"; else url = url.replace(/FILTER=\d+/g, "FILTER=1");
      if (!url.includes("PARTITION_PRICE=")) url += "&PARTITION_PRICE=0"; else url = url.replace(/PARTITION_PRICE=\d+/g, "PARTITION_PRICE=0");
      route.continue({ url });
    });
    await page.evaluate(() => document.getElementById("samo_popup")?.remove());
    const btn = await page.$(".load");
    if (!btn) { await page.unroute("**samo_action=PRICES**"); return []; }
    await btn.click({ force: true });
    try { await page.waitForSelector("tr.price_info", { timeout: 20_000 }); } catch {
      // Check captcha before giving up
      if (await this.isCaptchaPresent(page)) {
        await page.unroute("**samo_action=PRICES**");
        throw new KompasCaptchaRequiredException("reuse-captcha", (await this.getCaptchaImageSrc(page)) ?? "");
      }
      await page.unroute("**samo_action=PRICES**");
      return [];
    }
    await page.waitForTimeout(800);
    if (await this.isCaptchaPresent(page)) {
      await page.unroute("**samo_action=PRICES**");
      const src = await this.getCaptchaImageSrc(page);
      throw new KompasCaptchaRequiredException("reuse-captcha", src ?? "");
    }
    await page.unroute("**samo_action=PRICES**");
    const offers = await this.extractPageOffers(page);
    return offers.map((r) => this.normalizeOffer(r, query));
  }

  async searchCatalog(query: SupplierSearchQuery) {
    const { result, coverage } = await withCatalogCoverage(async () => {
      try {
        return await this.search(query);
      } catch (error) {
        recordCatalogError((error as Error).message);
        throw error;
      }
    });
    return { offers: result, coverage };
  }

  // ── Geo Discovery (provider-agnostic contract) ─────────────────────

  /**
   * Discover KOMPAS geo options for a country. TWO dimensions are captured:
   * - TOURINC: tour programs ("AE: Дубай из Баку (GDS: AZAL)") — kind=TOUR;
   * - TOWNS: the city/resort tree (verified supplier capture sends
   *   TOWNS=<ids>&TOWNS_ANY=0 at the network layer). The form has no
   *   select[name=TOWNS] — the widget lives in a SAMO popup. We extract it
   *   from the popup markup when present; the popup is re-opened by SAMO
   *   on widget click. kind=TOWN for each option.
   * Opens one headless page (no search submit), read-only against supplier.
   */
  async discoverGeoOptions(countryExternalId?: string): Promise<SupplierGeoOption[]> {
    return this.runGeoDiscovery(countryExternalId, {
      formPath: "search_tour",
      townFromInc: BAKU_TOWNFROMINC,
      includeTours: true,
    });
  }

  /**
   * Geo discovery from the HOTEL form (search_hotel): hotel-only STATEINCs
   * (53 hotel countries vs ~23 tour ones) can never be discovered via the
   * tours form. Reads the TOWNS/STARS checklists + the state's hotelDynamic
   * dictionary; no TOWNFROMINC (a stay-only search has no departure city) and
   * no TOUR select. TOWNS id space is shared with search_tour (verified probe
   * 2026-10-13: TOWNS=941 on search_hotel → rows city=Батуми only).
   */
  async discoverHotelGeoOptions(countryExternalId?: string): Promise<SupplierGeoOption[]> {
    return this.runGeoDiscovery(countryExternalId, {
      formPath: "search_hotel",
      includeTours: false,
    });
  }

  private async runGeoDiscovery(
    countryExternalId: string | undefined,
    opts: { formPath: string; townFromInc?: string; includeTours: boolean },
  ): Promise<SupplierGeoOption[]> {
    const stateInc = countryExternalId ?? "";
    if (!/^(0|[1-9]\d*)$/.test(stateInc)) return [];
    const browser = await this.getBrowser();
    const context = await browser.newContext({
      userAgent: KOMPAS_USER_AGENT,
      viewport: { width: 1366, height: 900 },
      locale: "ru-RU",
    });
    try {
      const page = await context.newPage();
      await page.goto(`${this.baseUrl}/${opts.formPath}`, { waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForFunction(
        () => (window as any).samo?.page_ready === true,
        { timeout: 15_000 },
      );
      await page.evaluate(() => {
        document.getElementById("samo_popup")?.remove();
        document.getElementById("samo_popup_mini")?.remove();
      });
      if (opts.townFromInc) {
        await this.setSamoSelect(page, "TOWNFROMINC", opts.townFromInc);
        await page.waitForTimeout(500);
      }
      // The country list is rebuilt after the departure city changes; without
      // waiting for the target STATEINC we would ingest the default country's
      // towns under the requested one (verified: EG run read Mauritius).
      const hasState = await page
        .waitForFunction(
          (v) => {
            const sel = document.querySelector("select[name=STATEINC]") as HTMLSelectElement | null;
            return !!sel && Array.from(sel.options).some((o) => o.value === v);
          },
          stateInc,
          { timeout: 20_000 },
        )
        .then(() => true)
        .catch(() => false);
      if (!hasState || !(await this.setSamoSelect(page, "STATEINC", stateInc))) {
        this.logger.warn(`KOMPAS discover: STATEINC=${stateInc} unavailable — skipping country`);
        return [];
      }
      await page.waitForTimeout(4_000);
      const applied = await page.evaluate(() => {
        const sel = document.querySelector("select[name=STATEINC]") as HTMLSelectElement | null;
        return sel?.value ?? "";
      });
      if (applied !== stateInc) {
        this.logger.warn(`KOMPAS discover: STATEINC stuck at ${applied || "?"} (wanted ${stateInc}) — skipping`);
        return [];
      }

      const result: SupplierGeoOption[] = [];

      // Dimension 1: TOURINC select (tour form only — search_hotel has none).
      if (opts.includeTours) {
        const tours = await page.evaluate(() => {
          const sel = document.querySelector("select[name=TOURINC]") as HTMLSelectElement | null;
          if (!sel) return [];
          return Array.from(sel.options)
            .filter((o) => o.value && o.value !== "0")
            .map((o) => ({
              externalId: o.value,
              label: (o.textContent ?? "").replace(/\s+/g, " ").trim(),
            }));
        });
        for (const o of tours) result.push({ ...o, kind: "TOUR", countryExternalId: stateInc });
      }

      // Dimension 2: TOWNS checkbox-list widget (div.checklistbox.TOWNS).
      // Lazy-populated after the townssearch input gains focus. The form is
      // hierarchical: div.groupbox > label.groupname (city/region header) +
      // div.groupboxChildren (its towns). Each option:
      // input[value=<townId>] inside a label with the town name. Group
      // headers have value="on" — skipped. parentLabel keeps the hierarchy so
      // ingest can tell a city's own town from the resorts under it.
      await page.evaluate(() => {
        const inp = document.querySelector("input.townssearch") as HTMLInputElement | null;
        if (inp) { inp.focus(); inp.click(); }
      });
      await page.waitForTimeout(500);
      const towns = await page.evaluate(() => {
        const box = document.querySelector("div.checklistbox.TOWNS") as HTMLElement | null;
        if (!box) return [];
        const out: { externalId: string; label: string; parentLabel?: string }[] = [];
        const seen = new Set<string>();
        const push = (inp: HTMLInputElement, group?: string) => {
          if (!/^\d+$/.test(inp.value) || seen.has(inp.value)) return;
          seen.add(inp.value);
          out.push({
            externalId: inp.value,
            label: (inp.closest("label")?.textContent ?? "").replace(/\s+/g, " ").trim(),
            ...(group ? { parentLabel: group } : {}),
          });
        };
        for (const gb of Array.from(box.querySelectorAll("div.groupbox"))) {
          const name = (gb.querySelector("label.groupname")?.textContent ?? "")
            .replace(/\s+/g, " ")
            .trim() || undefined;
          for (const inp of Array.from(gb.querySelectorAll("div.groupboxChildren input"))) {
            push(inp as HTMLInputElement, name);
          }
        }
        for (const inp of Array.from(box.querySelectorAll("input"))) {
          if ((inp as HTMLInputElement).closest("div.groupbox")) continue;
          push(inp as HTMLInputElement);
        }
        return out;
      });
      for (const o of towns) result.push({ ...o, kind: "TOWN", countryExternalId: stateInc });

      // Dimension 3: STARS checklistbox (hotel categories). SAMO renders it
      // as div.checklistbox.STARS with input[value=<id>] + label text like
      // "5*", "4*", "HV-1". Values differ per supplier, so they are ingested
      // as kind=STAR links — the frontend «Категория отеля» list is built
      // from them (labels mapped back to star counts for search filters).
      const stars = await page.evaluate(() => {
        const box = document.querySelector("div.checklistbox.STARS") as HTMLElement | null;
        if (!box) return [];
        const out: { externalId: string; label: string }[] = [];
        const seen = new Set<string>();
        for (const inp of Array.from(box.querySelectorAll("input"))) {
          const el = inp as HTMLInputElement;
          if (!/^\d+$/.test(el.value) || seen.has(el.value)) continue;
          seen.add(el.value);
          out.push({
            externalId: el.value,
            label: (el.closest("label")?.textContent ?? "").replace(/\s+/g, " ").trim(),
          });
        }
        return out;
      });
      for (const o of stars) result.push({ ...o, kind: "STAR", countryExternalId: stateInc });

      // Dimension 4: hotel dictionary — the form embeds the state's full hotel
      // list as the inline samo.hotelDynamic JSON (verified over plain HTTP,
      // state-scoped). No browser interaction needed: one GET of the form with
      // the already-validated STATEINC. Each entry's townKey matches kind=TOWN
      // externalIds so ingest can geo-link the hotel.
      try {
        const dictUrl =
          `${this.baseUrl}/${opts.formPath}?` +
          (opts.townFromInc ? `TOWNFROMINC=${encodeURIComponent(opts.townFromInc)}&` : "") +
          `STATEINC=${encodeURIComponent(stateInc)}`;
        const res = await supplierGuard("KOMPAS").run(() => fetch(dictUrl, {
          headers: {
            "User-Agent": KOMPAS_USER_AGENT,
            "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
          },
        }));
        supplierGuard("KOMPAS").noteStatus(res.status);
        if (res.ok) {
          const hotels = parseSamoHotelDynamic(await res.text());
          for (const h of hotels) {
            result.push({
              externalId: h.id,
              label: h.name,
              kind: "HOTEL",
              countryExternalId: stateInc,
              townKey: h.townKey,
            });
          }
        } else {
          this.logger.warn(`KOMPAS discover: hotel dictionary HTTP ${res.status} for STATEINC=${stateInc}`);
        }
      } catch (e) {
        this.logger.warn(
          `KOMPAS discover: hotel dictionary fetch failed for STATEINC=${stateInc}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }

      return result;
    } finally {
      await context.close().catch(() => {});
    }
  }

  // ── DOM Extraction ────────────────────────────────────────────────

  private async extractPageOffers(page: Page): Promise<any[]> {
    return page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll("tr.price_info"));
      const results: any[] = [];
      for (const row of rows) {
        const classes = row.className;
        const hotelKey = classes.match(/hotelKey-(\d+)/)?.[1] ?? "";
        const spoKey = classes.match(/spoKey-(\d+)/)?.[1] ?? "";
        const tourKey = classes.match(/tourKey-(\d+)/)?.[1] ?? "";
        const mealKey = classes.match(/mealKey-(\d+)/)?.[1] ?? "";
        const roomKey = classes.match(/roomKey-(\d+)/)?.[1] ?? "";
        const nights = parseInt(classes.match(/nights-(\d+)/)?.[1] ?? "0");
        const checkIn = classes.match(/checkIn-(\d+)/)?.[1] ?? "";
        const adults = parseInt(classes.match(/adult-(\d+)/)?.[1] ?? "0");
        const children = parseInt(classes.match(/child-(\d+)/)?.[1] ?? "0");
        const stateKey = classes.match(/stateKey-(\d+)/)?.[1] ?? "";
        const townFromKey = classes.match(/townFromKey-(\d+)/)?.[1] ?? "";
        const claim = row.getAttribute("data-cat-claim") ?? "";

        const hotel = row.querySelector(".link-hotel")?.textContent?.trim() ?? "";
        const priceEl = row.querySelector("[data-cat-price]");
        // §1A: use converted/visible price (data-converted-price-number) — matches what user sees on site.
        // data-cat-price is base package price WITHOUT transfer/flight cost.
        const price = priceEl?.getAttribute("data-converted-price-number")
          ?? priceEl?.getAttribute("data-cat-price")
          ?? "0";
        // §AZN: prices are requested in AZN (CURRENCY=13); data-converted-price-number
        // is the AZN price the user sees on the site. data-currency_title may say
        // "USD" (Kompas quirk for tours) — ignore the label, the number is in AZN.
        const currency = "AZN";
        const departureDate = row.querySelector(".sortie")?.textContent?.trim() ?? "";
        const transport = row.querySelector(".transport")?.textContent?.trim() ?? "";

        const cells = row.querySelectorAll("td");
        let roomText = "";
        let mealText = "";
        if (cells.length >= 8) {
          mealText = cells[6]?.textContent?.trim() ?? "";
          roomText = cells[7]?.textContent?.trim() ?? "";
        }

        // Availability markers (SAMO): seats left on the flight (freight) and
        // sales-stop flag. Absent markers = unknown (null), NOT available.
        let flightSeatsAvailable: boolean | null = null;
        const frAttrs = (row.getAttribute("data-fr-place") ?? row.getAttribute("data-freight-place") ?? "").trim();
        const frCellText = (row.querySelector(".freight, .flight, .sortie")?.textContent ?? "").toLowerCase();
        if (/нет\s*мест|no\s*seats|places?-0\b|fr-place-0\b/.test(frCellText) || frAttrs === "0") {
          flightSeatsAvailable = false;
        } else if (frAttrs === "1" || /есть\s*места|seats\s*available|fr-place-1\b/.test(frCellText)) {
          flightSeatsAvailable = true;
        }
        let stopSale: boolean | null = null;
        const stopEl = row.querySelector("[data-stop-sale], [data-blocked], .stop-sale") as HTMLElement | null;
        if (stopEl) {
          const v = stopEl.getAttribute("data-stop-sale") ?? stopEl.getAttribute("data-blocked");
          if (v === "1" || v === "true" || stopEl.className.includes("stop-sale")) stopSale = true;
          else if (v === "0" || v === "false") stopSale = false;
        }
        // SAMO marks fully stopped rows with a dedicated class.
        const rowClass = row.className;
        if (/stopsale|stop-sale|blocked/i.test(rowClass)) stopSale = true;

        results.push({
          hotelKey, spoKey, tourKey, mealKey, roomKey,
          nights, checkIn, adults, children, stateKey, townFromKey,
          claim, hotel, price: parseFloat(price), currency,
          departureDate, transport,
          roomText, mealText,
          flightSeatsAvailable, stopSale,
        });
      }
      return results;
    });
  }

  // ── Normalize Raw Offer ───────────────────────────────────────────

  private normalizeOffer(raw: any, query: SupplierSearchQuery): SupplierOffer {
    const now = new Date();
    const dateStr = raw.departureDate.replace(/\s+/g, " ").trim();
    const dateMatch = dateStr.match(/(\d{2})\.(\d{2})\.(\d{4})/);
    const departureDate = dateMatch
      ? `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`
      : this.parseCheckInDate(raw.checkIn);

    const offer: SupplierOffer = {
      supplierCode: this.code,
      // Composite id (parity with KazUnion): spoKey is the program group id
      // (probe: 3000 rows of one program share ONE spoKey) — a bare spoKey
      // collapses every hotel/room/meal variant in the aggregator dedupe.
      // §NIGHTS: nights is part of the id — the same spo/hotel/room/meal
      // routinely sells 3-night and 7-night variants on the same check-in
      // (probe 2026-10-14: 444/500 composite ids collide across 3..3 and 7..7
      // result sets); without it the aggregator dedupe silently drops every
      // later-night variant of an offer.
      externalOfferId: `${raw.spoKey}-${raw.hotelKey}-${raw.checkIn}-${raw.roomKey}-${raw.mealKey}-${raw.nights}`,
      externalClaim: raw.claim,
      hotel: raw.hotel || query.hotel || undefined,
      hotelExternalId: raw.hotelKey || query.hotelExternalId || undefined,
      tour: raw.tourKey || undefined,
      departureDate,
      nights: raw.nights,
      room: raw.roomText || raw.roomKey || query.room || undefined,
      meal: raw.mealText || raw.mealKey || query.meal || undefined,
      adults: raw.adults || (query.adults ?? 2),
      children: raw.children || (query.children ?? 0),
      childAges: query.childAges ?? [],
      price: {
        amount: raw.price,
        currency: raw.currency,
        fetchedAt: now,
        expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
        queryHash: "",
        source: this.code,
      },
      availability: "AVAILABLE" as SupplierAvailability,
      transport: raw.transport || undefined,
      fetchedAt: now,
      expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
      rawMetadata: {
        spoKey: raw.spoKey,
        hotelKey: raw.hotelKey,
        tourKey: raw.tourKey,
        mealKey: raw.mealKey,
        roomKey: raw.roomKey,
        roomText: raw.roomText,
        mealText: raw.mealText,
        catClaim: raw.claim,
        tourIncValue: query.tourIncValue,
        tourIncName: query.tourIncName,
        programGroupInc: (query as KompasSearchQuery).programGroupInc,
        stars: (query as KompasSearchQuery).stars,
        towns: (query as KompasSearchQuery).towns,
        freightType: (query as KompasSearchQuery).freightType,
        // §1A: geography from KOMPAS DOM stateKey, NOT from query/tour name
        stateKey: raw.stateKey,
        townFromKey: raw.townFromKey,
        country: KompasSupplierAdapter.STATE_INC_TO_COUNTRY[raw.stateKey] ?? "Unknown",
        flightSeatsAvailable: raw.flightSeatsAvailable ?? null,
        stopSale: raw.stopSale ?? null,
      },
    };

    // Honest availability: row is bookable only when the flight has seats
    // and sales are not stopped. Unknown markers keep UNKNOWN (never fake
    // AVAILABLE — §1A verified-context rule).
    if (raw.stopSale === true) {
      (offer as any).availability = "NOT_AVAILABLE" as SupplierAvailability;
    } else if (raw.flightSeatsAvailable === false) {
      (offer as any).availability = "NOT_AVAILABLE" as SupplierAvailability;
    }
    return offer;
  }

  private parseCheckInDate(checkIn: string): string {
    if (/^\d{8}$/.test(checkIn)) {
      return `${checkIn.slice(0, 4)}-${checkIn.slice(4, 6)}-${checkIn.slice(6, 8)}`;
    }
    return checkIn;
  }

  // ── Re-check ──────────────────────────────────────────────────────

  private async promoteCaptcha(err: unknown, newOperation: "search" | "priceCalendar" | "refreshPrice" | "refreshAvailability" | "getOffer", originalQuery: SupplierSearchQuery | PriceCalendarQuery | SupplierOfferRef): Promise<never> {
    if (err instanceof KompasCaptchaRequiredException && this.captchaStore) {
      const prev = this.captchaStore.get(err.challengeId);
      if (prev) {
        await this.captchaStore.consume(err.challengeId);
        const ch = this.captchaStore.create({
          supplier: "KOMPAS",
          operation: newOperation as any,
          originalQuery,
          context: prev.context,
          page: prev.page,
          captchaImage: err.captchaImage,
          mimeType: err.mimeType,
        });
        throw new KompasCaptchaRequiredException(ch.challengeId, ch.captchaImage, ch.mimeType);
      }
    }
    throw err as Error;
  }

  async getOffer(ref: SupplierOfferRef): Promise<SupplierOfferDetail> {
    const ctx = ref.searchContext;
    const query: SupplierSearchQuery = {
      country: ctx.country,
      departureCity: ctx.departureCity,
      destination: ctx.destination,
      adults: ctx.adults,
      children: ctx.children,
      childAges: ctx.childAges,
      hotel: ctx.hotel,
      room: ctx.room,
      meal: ctx.meal,
      nightsFrom: ctx.nightsFrom,
      nightsTo: ctx.nightsTo,
      departureDateFrom: ctx.departureDateFrom,
      departureDateTo: ctx.departureDateTo,
      tourIncValue: ctx.tourIncValue,
      tourIncName: ctx.tourIncName,
    };

    let offers: SupplierOffer[];
    try {
      offers = await this.search(query);
    } catch (err) {
      await this.promoteCaptcha(err, "getOffer", ref);
      throw err;
    }
    const match = this.matchOffer(offers, ref);

    if (match) {
      return { ...match, packageComposition: undefined, oldPrice: undefined, priceType: undefined };
    }

    // §5.5: no synthetic zero snapshot — established PRICE_UNAVAILABLE model.
    priceUnavailable(`KOMPAS offer ${ref.externalOfferId} not found for the original search context`);
  }

  async refreshPrice(ref: SupplierOfferRef): Promise<SupplierPriceSnapshot> {
    const ctx = ref.searchContext;
    const query: SupplierSearchQuery = {
      country: ctx.country,
      departureCity: ctx.departureCity,
      destination: ctx.destination,
      adults: ctx.adults,
      children: ctx.children,
      childAges: ctx.childAges,
      hotel: ctx.hotel,
      hotelExternalId: ctx.hotelExternalId,
      room: ctx.room,
      meal: ctx.meal,
      nightsFrom: ctx.nightsFrom,
      nightsTo: ctx.nightsTo,
      departureDateFrom: ctx.departureDateFrom,
      departureDateTo: ctx.departureDateTo,
      tourIncValue: ctx.tourIncValue,
      tourIncName: ctx.tourIncName,
    };

    let offers: SupplierOffer[];
    try {
      offers = await this.search(query);
    } catch (err) {
      await this.promoteCaptcha(err, "refreshPrice", ref);
      throw err;
    }
    const match = this.matchOffer(offers, ref);

    if (match) return match.price;

    // §5.5: no synthetic zero snapshot — established PRICE_UNAVAILABLE model.
    priceUnavailable(`KOMPAS offer ${ref.externalOfferId} no longer in search results`);
  }

  async refreshAvailability(ref: SupplierOfferRef): Promise<SupplierAvailabilitySnapshot> {
    const ctx = ref.searchContext;
    const query: SupplierSearchQuery = {
      country: ctx.country,
      departureCity: ctx.departureCity,
      destination: ctx.destination,
      adults: ctx.adults,
      children: ctx.children,
      childAges: ctx.childAges,
      hotel: ctx.hotel,
      hotelExternalId: ctx.hotelExternalId,
      room: ctx.room,
      meal: ctx.meal,
      nightsFrom: ctx.nightsFrom,
      nightsTo: ctx.nightsTo,
      departureDateFrom: ctx.departureDateFrom,
      departureDateTo: ctx.departureDateTo,
      tourIncValue: ctx.tourIncValue,
      tourIncName: ctx.tourIncName,
    };

    let offers: SupplierOffer[];
    try {
      offers = await this.search(query);
    } catch (err) {
      await this.promoteCaptcha(err, "refreshAvailability", ref);
      throw err;
    }
    const match = this.matchOffer(offers, ref);

    return {
      availability: match ? "AVAILABLE" : "NOT_AVAILABLE",
      fetchedAt: new Date(),
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    };
  }

  // ── Offer Matching ────────────────────────────────────────────────

  private matchOffer(offers: SupplierOffer[], ref: SupplierOfferRef): SupplierOffer | undefined {
    const ctx = ref.searchContext;
    const targetDate = ctx.departureDateFrom as string | undefined;
    const targetTourInc = ctx.tourIncValue as string | undefined;
    const targetRoom = (ctx.room as string | undefined) ?? (ref as any).room as string | undefined;

    if (targetDate && targetTourInc) {
      const exact = offers.find(
        (o) =>
          o.externalOfferId === ref.externalOfferId &&
          o.departureDate === targetDate &&
          (o.rawMetadata?.tourIncValue as string | undefined) === targetTourInc &&
          (!targetRoom || o.room === targetRoom || o.rawMetadata?.roomText === targetRoom),
      );
      if (exact) return exact;
    }

    if (targetDate && targetTourInc) {
      const byTourInc = offers.find(
        (o) =>
          o.externalOfferId === ref.externalOfferId &&
          o.departureDate === targetDate &&
          (o.rawMetadata?.tourIncValue as string | undefined) === targetTourInc,
      );
      if (byTourInc) return byTourInc;
    }

    if (targetDate) {
      const byDate = offers.find(
        (o) => o.externalOfferId === ref.externalOfferId && o.departureDate === targetDate,
      );
      if (byDate) return byDate;
    }

    return offers.find((o) => o.externalOfferId === ref.externalOfferId);
  }

  // ── Price Calendar ────────────────────────────────────────────────

  async getPriceCalendar(query: PriceCalendarQuery): Promise<PriceCalendarResult> {
    const now = new Date();

    const windows = this.generateCalendarWindows(query.dateFrom, query.dateTo);

    const baseSearch: SupplierSearchQuery = {
      adults: query.adults,
      children: query.children,
      childAges: query.childAges,
      hotel: query.hotel,
      hotelExternalId: query.hotelExternalId,
      room: query.room,
      meal: query.meal,
      nightsFrom: query.nights,
      nightsTo: query.nights,
      departureDateFrom: query.dateFrom,
      departureDateTo: query.dateTo,
      // §TOWNS: carry the city/resort filter from the calendar context —
      // a calendar opened for a city-specific hotel/offer must not silently
      // widen to the whole country.
      towns: (query as PriceCalendarQuery & { towns?: string }).towns,
      // §1A: derive destination from tourIncName prefix so search() sets STATEINC.
      // Explicit query.destination (from the search UI) takes precedence — without it
      // STATEINC is never set and KOMPAS returns 0 offers for the whole calendar.
      destination: query.destination
        ?? this.deriveCountryFromTourIncName(query.tourIncName)
        ?? this.deriveCountryFromTourIncName(query.tourIncNames?.[0])
        ?? undefined,
    };

    const programs = (query.tourIncValues?.length ?? 0) > 0
      ? query.tourIncValues!.map((v, i) => ({ value: v, name: query.tourIncNames?.[i] }))
      : query.tourIncValue
        ? [{ value: query.tourIncValue, name: query.tourIncName }]
        : [];

    const collected: SupplierOffer[] = [];
    let totalScanned = 0;

    for (const window of windows) {
      if (programs.length > 0) {
        for (const program of programs) {
          try {
            const offers = await this.search({
              ...baseSearch,
              departureDateFrom: window.from,
              departureDateTo: window.to,
              tourIncValue: program.value,
              tourIncName: program.name,
            });
            collected.push(...offers);
            totalScanned += offers.length;
          } catch (err) {
            if (err instanceof KompasCaptchaRequiredException) {
              await this.promoteCaptcha(err, "priceCalendar", query);
              throw err;
            }
            this.logger.warn(
              `KOMPAS window ${window.from}→${window.to} program ${program.value} failed: ${(err as Error).message}`,
            );
          }
        }
      } else {
        try {
          const offers = await this.search({
            ...baseSearch,
            departureDateFrom: window.from,
            departureDateTo: window.to,
          });
          collected.push(...offers);
          totalScanned += offers.length;
        } catch (err) {
          if (err instanceof KompasCaptchaRequiredException) {
            await this.promoteCaptcha(err, "priceCalendar", query);
            throw err;
          }
          this.logger.warn(
            `KOMPAS window ${window.from}→${window.to} failed: ${(err as Error).message}`,
          );
        }
      }
    }

    let filtered = collected;
    if (query.hotel) {
      // Normalize whitespace: supplier hotel strings contain line breaks and
      // runs of spaces; the query hotel may come pre-normalized from the UI.
      const norm = (s: string) => s.toLowerCase().replace(/\s*\r?\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
      const h = norm(query.hotel);
      filtered = collected.filter(
        (o) => (o.hotel && norm(o.hotel).includes(h)) ||
          (query.hotelExternalId != null && o.hotelExternalId === query.hotelExternalId),
      );
    }

    const deduped = this.deduplicateCalendarOffers(filtered);

    const dateMap = new Map<string, SupplierOffer[]>();
    for (const offer of deduped) {
      const existing = dateMap.get(offer.departureDate) || [];
      existing.push(offer);
      dateMap.set(offer.departureDate, existing);
    }

    const allDates: string[] = [];
    const current = new Date(query.dateFrom);
    const end = new Date(query.dateTo);
    while (current <= end) {
      allDates.push(this.formatDate(current));
      current.setDate(current.getDate() + 1);
    }

    const entries: PriceCalendarEntry[] = [];
    for (const date of allDates) {
      const dateOffers = dateMap.get(date);

      if (dateOffers && dateOffers.length > 0) {
        const sorted = dateOffers.sort((a, b) => a.price.amount - b.price.amount);
        const best = sorted[0];

        entries.push({
          date,
          price: best.price.amount,
          currency: best.price.currency,
          availability: best.availability,
          offerCount: dateOffers.length,
          offers: sorted.map((o) => ({
            tourIncValue: (o.rawMetadata?.tourIncValue as string) ?? "",
            tourIncName: (o.rawMetadata?.tourIncName as string) ?? undefined,
            externalOfferId: o.externalOfferId,
            externalClaim: o.externalClaim,
            hotel: o.hotel,
            hotelExternalId: o.hotelExternalId,
            departureDate: o.departureDate,
            nights: o.nights,
            room: o.room,
            meal: o.meal,
            adults: o.adults,
            children: o.children,
            childAges: o.childAges,
            availability: o.availability,
            price: o.price.amount,
            currency: o.price.currency,
            transport: o.transport,
            oneWay: /no return|без обратного/i.test((o.rawMetadata?.tourIncName as string) ?? ""),
          })),
          bestOfferRef: {
            supplierCode: this.code,
            externalOfferId: best.externalOfferId,
            externalClaim: best.externalClaim,
            searchContext: {
              adults: query.adults,
              children: query.children,
              childAges: query.childAges,
              hotel: query.hotel,
              hotelExternalId: query.hotelExternalId,
              room: query.room,
              meal: query.meal,
              nightsFrom: query.nights,
              nightsTo: query.nights,
              tourIncValue: (best.rawMetadata?.tourIncValue as string) ?? query.tourIncValue,
              tourIncName: (best.rawMetadata?.tourIncName as string) ?? query.tourIncName,
              destination: query.destination,
              country: query.destination,
              towns: (query as { towns?: string }).towns,
            },
          },
        });
      } else {
        entries.push({
          date,
          price: null,
          currency: null,
          availability: "NOT_AVAILABLE",
          offerCount: 0,
          absenceCode: "SUPPLIER_NO_RESULT",
          absenceText: "Цена не получена — KOMPAS не предоставил предложение на эту дату",
        });
      }
    }

    entries.sort((a, b) => a.date.localeCompare(b.date));

    return {
      supplierCode: this.code,
      contextHash: JSON.stringify({
        hotel: query.hotel,
        room: query.room,
        meal: query.meal,
        adults: query.adults,
        children: query.children,
        nights: query.nights,
      }),
      entries,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      fetchedAt: now,
      expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
      totalOffersScanned: totalScanned,
    };
  }

  // ── Helpers ───────────────────────────────────────────────────────

  private generateCalendarWindows(from: string, to: string): Array<{ from: string; to: string }> {
    const windows: Array<{ from: string; to: string }> = [];
    const maxDays = KompasSupplierAdapter.CALENDAR_WINDOW_DAYS;
    let current = new Date(from);
    const end = new Date(to);
    while (current < end) {
      const windowEnd = new Date(current);
      windowEnd.setDate(windowEnd.getDate() + maxDays - 1);
      if (windowEnd > end) windowEnd.setTime(end.getTime());
      windows.push({ from: this.formatDate(current), to: this.formatDate(windowEnd) });
      current = new Date(windowEnd);
      current.setDate(current.getDate() + 1);
    }
    return windows;
  }

  private formatDate(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  private isoToSamodate(iso: string): string {
    const [y, m, d] = iso.split("-");
    return `${d}.${m}.${y}`;
  }

  private deduplicateCalendarOffers(offers: SupplierOffer[]): SupplierOffer[] {
    const seen = new Map<string, SupplierOffer>();
    for (const offer of offers) {
      const roomKey = (offer.rawMetadata as any)?.roomKey ?? "";
      const mealKey = (offer.rawMetadata as any)?.mealKey ?? "";
      const roomText = offer.room ?? "";
      const mealText = offer.meal ?? "";
      const key = `${offer.externalOfferId}|${offer.departureDate}|${roomKey}|${mealKey}|${roomText}|${mealText}`;
      if (!seen.has(key)) {
        seen.set(key, offer);
      } else {
        const existing = seen.get(key)!;
        if (offer.price.amount > existing.price.amount) {
          seen.set(key, offer);
        }
      }
    }
    return Array.from(seen.values());
  }

  // ── KOMPAS-specific Mappings ─────────────────────────────────────

  private static readonly STATE_INC_TO_COUNTRY: Record<string, string> = {
    "17": "Turkey", "37": "Egypt", "23": "UAE", "40": "Maldives",
    "28": "Thailand", "6": "India", "11": "Indonesia", "27": "Sri Lanka",
    "30": "Georgia", "31": "China", "33": "Singapore", "12": "Malaysia",
    "7": "Kazakhstan", "14": "Uzbekistan", "22": "USA", "59": "Switzerland",
    "94": "Japan", "86": "Mauritius", "109": "Zanzibar", "111": "Qatar",
    "139": "Kenya", "51": "Austria", "77": "Seychelles",
  };

  private static readonly TOWN_INC_MAP: Record<string, string> = {
    "baku": "1411", "баку": "1411",
    "vienna": "538", "вена": "538",
    "minsk": "873", "минск": "873",
    "moscow": "1", "москва": "1",
    "stpetersburg": "2", "петербург": "2", "санкт-петербург": "2",
  };

  private mapDepartureCity(city?: string): string | null {
    if (!city) return null;
    return KompasSupplierAdapter.TOWN_INC_MAP[city.trim().toLowerCase()] ?? null;
  }

  private mapStateInc(country?: string): string | null {
    if (!country) return null;
    const norm = country.trim().toLowerCase();
    const stateIncMap: Record<string, string> = {
      "turkey": "17", "türkiye": "17", "turkiye": "17", "turquía": "17", "tr": "17", "турция": "17",
      "egypt": "37", "egypte": "37", "misr": "37", "египет": "37", "eg": "37",
      "uae": "23", "оаэ": "23", "dubai": "23", "ae": "23", "эмираты": "23",
      "maldives": "40", "мальдивы": "40", "mv": "40",
      "thailand": "28", "таиланд": "28", "th": "28",
      "india": "6", "индия": "6", "in": "6",
      "indonesia": "11", "индонезия": "11", "id": "11",
      "sri lanka": "27", "шри-ланка": "27", "srilanka": "27", "lk": "27",
      "georgia": "30", "грузия": "30", "ge": "30",
      "china": "31", "китай": "31", "cn": "31",
      "singapore": "33", "сингапур": "33", "sg": "33",
      "malaysia": "12", "малайзия": "12", "my": "12",
      "kazakhstan": "7", "казахстан": "7", "kz": "7",
      "uzbekistan": "14", "узбекистан": "14", "uz": "14",
      "usa": "22", "сша": "22", "united states": "22", "us": "22",
      "switzerland": "59", "швейцария": "59", "ch": "59",
      "japan": "94", "япония": "94", "jp": "94",
      "mauritius": "86", "маврикий": "86", "mu": "86",
      "zanzibar": "109", "занзибар": "109", "tanzania": "109", "tz": "109",
      "qatar": "111", "катар": "111", "qa": "111",
      "kenya": "139", "кения": "139", "ke": "139",
      "austria": "51", "австрия": "51", "at": "51",
      "seychelles": "77", "сейшелы": "77", "sc": "77",
      "сейшельские острова": "77", "сейшельские о-ва": "77", "республика сейшелы": "77",
      "seychelles islands": "77",
    };
    return stateIncMap[norm] ?? null;
  }

  /**
   * Derive STATEINC from tourIncName prefix (e.g. "TR: ..." → "17" for Turkey).
   * KOMPAS tourIncName format: "XX: ..." where XX is a country code.
   */
  private deriveStateIncFromTourIncName(tourIncName?: string): string | null {
    if (!tourIncName) return null;
    const prefix = tourIncName.split(":")[0]?.trim().toUpperCase();
    if (!prefix) return null;
    const prefixMap: Record<string, string> = {
      "TR": "17", "EG": "37", "AE": "23", "MDV": "40", "TH": "28",
      "IND": "6", "ID": "11", "SL": "27", "GE": "30", "CH": "31",
      "SIN": "33", "MY": "12", "KZ": "7", "UZB": "14", "US": "22",
      "CHE": "59", "JP": "94", "MRU": "86", "TZ": "109", "QA": "111",
      "KE": "139", "AUT": "51", "SEY": "77",
    };
    return prefixMap[prefix] ?? null;
  }

  /**
   * Derive country name from tourIncName prefix for use with mapStateInc.
   * E.g. "TR: Стамбул из Баку" → "Turkey"
   */
  private deriveCountryFromTourIncName(tourIncName?: string): string | null {
    const stateId = this.deriveStateIncFromTourIncName(tourIncName);
    if (!stateId) return null;
    return KompasSupplierAdapter.STATE_INC_TO_COUNTRY[stateId] ?? null;
  }

  private async setSamoSelect(page: Page, name: string, value: string, quiet = false): Promise<boolean> {
    try {
      const ok = await page.evaluate(
        ({ name, value }: { name: string; value: string }) => {
          const sel = document.querySelector(`select[name=${name}]`) as HTMLSelectElement | null;
          if (!sel) return false;
          const opt = Array.from(sel.options).find((o) => o.value === value);
          if (!opt) return false;
          sel.value = value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          // The SAMO form can re-render dependent selects synchronously. Report
          // whether the requested value survived that re-render; callers that
          // need a hard guarantee verify it again after the wait.
          return sel.value === value;
        },
        { name, value },
      );
      if (ok) {
        await page.waitForTimeout(300);
        this.logger.debug(`Set KOMPAS ${name} = ${value}`);
      } else if (quiet) {
        // Known-absent control (e.g. TOWNS lives in a SAMO popup and is applied
        // at the network layer) — expected, so do not raise a warning.
        this.logger.debug(`KOMPAS select ${name} not present in DOM (applied at network layer)`);
      } else {
        this.logger.warn(`KOMPAS select ${name} = ${value} not set (missing select/option)`);
      }
      return ok;
    } catch {
      return false;
    }
  }

  // ── HOTEL category search (search_hotel) ───────────────────────────
  /**
   * Fetch + parse raw hotel price rows from the `/search_hotel` SAMO search.
   *
   * Reuses the shared KOMPAS machinery (browser + anonymous `samo` session +
   * captcha solve) from the tour path. Differences vs a tour search:
   *  • endpoint is `search_hotel` (NOT `search_tour`);
   *  • NO departure city (the hotel form has no TOWNFROMINC);
   *  • TOURINC is always 0 (stay-only, no tour program);
   *  • the PRICES response is captured RAW and parsed via DOMParser — a direct
   *    PRICES action injects the table with `samo.jQuery().ehtml()` but does
   *    NOT render rows into the live page DOM (verified 2026-10-12), so we
   *    parse the response body instead of the DOM. 100 rows arrive inline in
   *    the FIRST response per page (PRICEPAGE pagination).
   *  • ASYNC ("dynamic") states (verified 2026-10-13: BG) answer the first
   *    PRICES call with a ~1.2KB empty script carrying samo.location →
   *    …&DOLOAD=1; following that redirect loads the full results page whose
   *    own scripts pull the rows via samo_action=getPricesDynamic (273 rows
   *    for Bansko 2026-12). The route captures all samo_action follow-ups and
   *    the parser picks the first payload that yields rows.
   *
   * Additive: does not touch the tour `search()` flow.
   */
  async searchHotelRows(opts: {
    stateInc: string;
    checkInBeg: string; // YYYYMMDD
    checkInEnd: string; // YYYYMMDD
    nightsFrom: number;
    nightsTo: number;
    adults: number;
    children: number;
    childAges?: number[];
    /** Restrict to a single KOMPAS hotel (hotelKey) when set. */
    hotelExternalId?: string;
    /**
     * Supplier-town ids (CSV) resolved from Master Geography by the aggregator.
     * → `TOWNS=<ids>&TOWNS_ANY=0` (verified probe: tours-dict id 941 → rows
     * city=Батуми only — the id space is shared between search_tour and
     * search_hotel).
     */
    towns?: string;
    /** Pages to pull (PRICEPAGE 1..N). v1 default 1 (inline rows). */
    maxPages?: number;
  }): Promise<KompasHotelRawRow[]> {
    const maxPages = Math.max(1, opts.maxPages ?? 1);
    let browser: Browser | null = null;
    let context: BrowserContext | null = null;
    try {
      browser = await this.getBrowser();
      context = await browser.newContext({
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
        locale: "ru-RU",
      });
      const page = await context.newPage();

      // Establish the anonymous samo session on the hotel search page.
      await page.goto(`${this.baseUrl}/search_hotel`, {
        waitUntil: "networkidle",
        timeout: 60_000,
      });
      await page
        .waitForFunction(
          () =>
            typeof (window as unknown as { samo?: { page_ready?: boolean } }).samo !== "undefined" &&
            (window as unknown as { samo: { page_ready?: boolean } }).samo.page_ready === true,
          { timeout: 15_000 },
        )
        .catch(() => {});

      if (await this.isCaptchaPresent(page)) {
        await this.autoSolveCaptchaOrThrow(page, context, "search", {
          service: "hotels",
          country: opts.stateInc,
        } as SupplierSearchQuery);
      }
      await page.evaluate(() => {
        document.getElementById("samo_popup")?.remove();
        document.getElementById("samo_popup_mini")?.remove();
      });

      // Capture every samo_action response body (raw) via route interception.
      // §DOLOAD: some states (verified: BG) answer the first PRICES call with a
      // ~1.2KB empty script that only carries samo.location → …&DOLOAD=1; the
      // redirect never executes here (the bare script has no samo runtime), and
      // the rows arrive later from the DOLOAD page via
      // samo_action=getPricesDynamic (probe: Bansko 2026-12 → 273 price_info
      // rows). So the capture covers the dynamic follow-up actions, not only
      // PRICES — parseAny() picks the first payload that actually parses.
      const RAW_ROUTE = "**samo_action=**";
      const rawPages: string[] = [];
      await page.route(RAW_ROUTE, async (route) => {
        try {
          const response = await route.fetch();
          rawPages.push(await response.text());
          await route.fulfill({ response });
        } catch {
          await route.abort().catch(() => {});
        }
      });

      const parseAny = async (): Promise<KompasHotelRawRow[]> => {
        for (const raw of rawPages) {
          const parsed = await this.parseHotelPricesRaw(page, raw, opts.stateInc);
          if (parsed.length) return parsed;
        }
        return [];
      };

      const rows: KompasHotelRawRow[] = [];
      for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
        const url = this.buildHotelPricesUrl(opts, pageNo);
        rawPages.length = 0;
        await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 }).catch(() => {});
        await page.waitForTimeout(800);
        let pageRows = await parseAny();
        if (!pageRows.length) {
          // Async-search state: follow the server's own DOLOAD redirect and let
          // the page's scripts pull the rows (checkDynamicPricesStatus →
          // getPricesDynamic). Filters survive — the DOLOAD URL is built by the
          // server from the PRICES params it already received (TOWNS included).
          const redirect = rawPages
            .map((raw) => /samo\.location\s*=\s*"([^"]+)"/.exec(raw)?.[1]?.replace(/\\\//g, "/"))
            .find((u) => u?.includes("DOLOAD=1"));
          if (!redirect) break;
          rawPages.length = 0;
          await page.goto(redirect, { waitUntil: "networkidle", timeout: 60_000 }).catch(() => {});
          const deadline = Date.now() + 25_000;
          do {
            pageRows = await parseAny();
            if (pageRows.length || Date.now() >= deadline) break;
            await page.waitForTimeout(500);
          } while (true);
          if (!pageRows.length) break;
        }
        recordCatalogPage(pageNo, null, pageNo === maxPages && pageRows.length > 0);
        rows.push(...pageRows);
      }

      await page.unroute(RAW_ROUTE).catch(() => {});
      return rows;
    } finally {
      await context?.close().catch(() => {});
      // Browser is owned by the adapter (shared with tour path) — do NOT close it here.
      void browser;
    }
  }

  /** Build the raw PRICES URL for a hotel search (page = PRICEPAGE). */
  private buildHotelPricesUrl(
    opts: {
      stateInc: string;
      checkInBeg: string;
      checkInEnd: string;
      nightsFrom: number;
      nightsTo: number;
      adults: number;
      children: number;
      childAges?: number[];
      hotelExternalId?: string;
      /** Supplier-town ids (CSV) → `TOWNS=<ids>&TOWNS_ANY=0`. */
      towns?: string;
    },
    page: number,
  ): string {
    const ages = opts.childAges?.length ? `&AGES=${opts.childAges.join(",")}` : "";
    const hotels = opts.hotelExternalId
      ? `&HOTELS_ANY=0&HOTELS=${encodeURIComponent(opts.hotelExternalId)}`
      : "&HOTELS_ANY=1&HOTELS=";
    // §TOWNS: city/resort filter — the site's own widget sends TOWNS=<ids>
    // &TOWNS_ANY=0 (verified probe on search_hotel: TOWNS=941 → rows city=Батуми
    // only). Country-level searches keep the form default TOWNS_ANY=1.
    const towns = opts.towns?.trim()
      ? `&TOWNS_ANY=0&townssearch=0&TOWNS=${encodeURIComponent(opts.towns.trim())}`
      : "&TOWNS_ANY=1&townssearch=0&TOWNS=";
    const params =
      `samo_action=PRICES` +
      `&STATEINC=${encodeURIComponent(opts.stateInc)}` +
      `&TOURINC=0` +
      `&PROGRAMGROUPINC=0` +
      `&CHECKIN_BEG=${encodeURIComponent(opts.checkInBeg)}` +
      `&NIGHTS_FROM=${encodeURIComponent(opts.nightsFrom)}` +
      `&CHECKIN_END=${encodeURIComponent(opts.checkInEnd)}` +
      `&NIGHTS_TILL=${encodeURIComponent(opts.nightsTo)}` +
      `&ADULT=${encodeURIComponent(opts.adults)}` +
      // §AZN: the site's hotel form posts CURRENCY=2 (USD); we ask for AZN so
      // the supplier performs the conversion and the read-path does not.
      `&CURRENCY=${KOMPAS_CURRENCY_INC}` +
      `&CHILD=${encodeURIComponent(opts.children)}` +
      ages +
      towns +
      `&STARS_ANY=1&STARS=` +
      hotels +
      `&MEALS_ANY=1&MEALS=` +
      `&ROOMS_ANY=1&ROOMS=` +
      `&FILTER=1` +
      `&MOMENT_CONFIRM=0` +
      `&UFILTER=` +
      `&HOTELTYPES=` +
      `&PARTITION_PRICE=` +
      `&PRICEPAGE=${page}` +
      `&DYN_SEPARATE=1`;
    return `${this.baseUrl}/search_hotel?${params}`;
  }

  /**
   * Parse a raw PRICES response body into structured hotel rows. The response
   * is a `<script>` that calls `samo.jQuery(...).ehtml(" <table class=res> ...rows... ")`;
   * we extract the ehtml string, unescape it, and parse with DOMParser (in the
   * page's JS context, which has DOMParser).
   */
  private async parseHotelPricesRaw(
    page: Page,
    raw: string,
    stateInc: string,
  ): Promise<KompasHotelRawRow[]> {
    const parsed = await page.evaluate(
      ({ rawText, state }) => {
        const start = rawText.indexOf('.ehtml("');
        if (start < 0) return [] as unknown[];
        const strStart = start + '.ehtml("'.length;
        const tableEnd = rawText.indexOf("<\\/table>", strStart);
        if (tableEnd < 0) return [] as unknown[];
        const closeQuote = rawText.indexOf('"', tableEnd);
        const escaped = rawText.slice(strStart, closeQuote < 0 ? undefined : closeQuote);
        const html = escaped
          .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
          .replace(/\\\//g, "/")
          .replace(/\\n/g, "\n")
          .replace(/\\"/g, '"')
          .replace(/\\t/g, "\t");
        const doc = new DOMParser().parseFromString(html, "text/html");
        const toNum = (s: string | null | undefined): number => {
          const n = Number(s);
          return Number.isFinite(n) ? n : 0;
        };
        const rows = Array.from(doc.querySelectorAll("tr.price_info"));
        return rows.map((row) => {
          const cls = row.getAttribute("class") || "";
          const cells = row.querySelectorAll("td");
          const priceEl = row.querySelector("[data-cat-price]");
          const hotelLink = row.querySelector(".link-hotel a");
          const linkHotelText = (row.querySelector(".link-hotel")?.textContent || "")
            .replace(/\s+/g, " ")
            .trim();
          const cityMatch = linkHotelText.match(/\(([^)]+)\)$/);
          // У части отелей нет карточки на kompastour.com → в <td class=link-hotel>
          // только текст «Name (City)» без <a>; имя берём из текста ячейки без города.
          const hotelName =
            (hotelLink?.textContent || "").replace(/\s+/g, " ").trim() ||
            (cityMatch ? linkHotelText.slice(0, cityMatch.index).trim() : linkHotelText);
          // cells[6]=meal, cells[7]=room (verified: [0]empty [1]date [2]program
          // [3]nights [4]hotel [5]availability [6]meal [7]room … [11]price).
          // Key values may be negative: dictionary-less dynamic (DOLOAD) rows
          // carry synthetic hotel ids (hotelKey--955302) and INT_MIN sentinels
          // for room/meal (roomKey--2147483647) — the minus must be captured,
          // otherwise every dynamic row parses with empty keys and collapses
          // into ONE externalOfferId downstream (verified: BG Bansko — 300 rows
          // deduped to 1 offer).
          return {
            stateInc: state,
            hotelKey: cls.match(/hotelKey-(-?\d+)/)?.[1] || "",
            tourKey: cls.match(/tourKey-(-?\d+)/)?.[1] || "",
            spoKey: cls.match(/spoKey-(-?\d+)/)?.[1] || "",
            mealKey: cls.match(/mealKey-(-?\d+)/)?.[1] || "",
            roomKey: cls.match(/roomKey-(-?\d+)/)?.[1] || "",
            nights: toNum(cls.match(/nights-(\d+)/)?.[1]),
            checkIn: cls.match(/checkIn-(\d+)/)?.[1] || "",
            adults: toNum(cls.match(/adult-(\d+)/)?.[1]),
            children: toNum(cls.match(/child-(\d+)/)?.[1]),
            hotelName,
            city: cityMatch ? cityMatch[1] : "",
            meal: cells[6]?.textContent?.trim() || "",
            room: cells[7]?.textContent?.trim() || "",
            price: toNum(priceEl?.getAttribute("data-converted-price-number")),
            currency: "AZN",
            hotelHref: hotelLink?.getAttribute("href") || "",
          };
        });
      },
      { rawText: raw, state: stateInc },
    );
    return parsed as KompasHotelRawRow[];
  }

  // ── Browser Lifecycle ─────────────────────────────────────────────

  private async getBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }
    const lockKey = "default";
    if (this.browserLock.has(lockKey)) {
      return this.browserLock.get(lockKey)!;
    }
    const launchPromise = chromium.launch({ headless: true });
    this.browserLock.set(lockKey, launchPromise);
    try {
      this.browser = await launchPromise;
      this.logger.log("KOMPAS Playwright browser launched");
      return this.browser;
    } finally {
      this.browserLock.delete(lockKey);
    }
  }

  async onModuleDestroy() {
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
  }
}
