import { Body, Controller, Get, HttpCode, Logger, Post, Query } from "@nestjs/common";
import { AzalAdapter } from "./azal.adapter";
import { AzalLocationsService } from "./azal.locations.service";
import { FlightSupplierRegistry } from "../flight-supplier.registry";
import { SupplierPricingService } from "../../pricing/supplier-pricing.service";
import type { FxRateInfo, ResolvedMarkup } from "../../pricing/supplier-pricing.service";
import type {
  AzalHistogramRequest,
  AzalHistogramResult,
} from "./azal.types";
import type {
  FlightCalendarDay,
  FlightCalendarRequest,
  FlightFare,
  FlightPrice,
  FlightSearchQuery,
} from "./flight.types";

/** One RT-combine breakdown leg (adapters keep per-leg amount+currency). */
interface MixedFareLeg {
  amount: number;
  currency: string;
  base?: number | null;
}

/**
 * Breakdown legs that MUST be converted per-leg: outbound+inbound present,
 * sellable, and in DIFFERENT currencies (same-currency sums are exact and
 * take the legacy single-convert path). Anything else → null (legacy path).
 */
function mixedBreakdownLegs(fare: FlightFare): { outbound: MixedFareLeg; inbound: MixedFareLeg } | null {
  const breakdown = (fare.facilities as { priceBreakdown?: { outbound?: unknown; inbound?: unknown } } | null | undefined)
    ?.priceBreakdown;
  const read = (leg: unknown): MixedFareLeg | null => {
    const l = leg as { amount?: unknown; currency?: unknown; base?: unknown } | null | undefined;
    if (typeof l?.amount !== "number" || l.amount <= 0 || typeof l?.currency !== "string" || !l.currency) return null;
    return {
      amount: l.amount,
      currency: l.currency,
      base: typeof l?.base === "number" ? l.base : null,
    };
  };
  const outbound = read(breakdown?.outbound);
  const inbound = read(breakdown?.inbound);
  if (!outbound || !inbound) return null;
  if (outbound.currency.toUpperCase() === inbound.currency.toUpperCase()) return null;
  return { outbound, inbound };
}

/**
 * AZAL flight API.
 *
 * Search and Calendar expose the supplier-neutral flight contract.
 * Histogram remains an optional AZAL-specific endpoint.
 *
 * Supplier Markup (STRICT PROMPT §16):
 *  - fan-out normalization applies the markup ONCE per fare/day price via
 *    SupplierPricingService (supplier price preserved in the `pricing` block);
 *  - POST /request derives displayedPrice SERVER-SIDE from a fresh re-search
 *    (recent response + TTL, else re-search) — body.price is never trusted.
 */
@Controller("supplier/azal")
export class AzalController {
  private readonly logger = new Logger(AzalController.name);
  constructor(
    private readonly azal: AzalAdapter,
    private readonly flightRegistry: FlightSupplierRegistry,
    private readonly locations: AzalLocationsService,
    private readonly pricing: SupplierPricingService,
  ) {}

  @Get("locations")
  async directory(@Query("refresh") refresh?: string) {
    return this.locations.getLocations(refresh === "true");
  }

  @Post("search")
  @HttpCode(200)
  async search(@Body() body: FlightSearchQuery) {
    const requestedSupplier = (body.supplier ?? "").trim().toUpperCase();
    const registry = this.flightRegistry.list();
    // "ALL"/absent = every registered supplier; otherwise only the picked one
    // is queried, so the request costs one supplier round-trip instead of two.
    const suppliers =
      requestedSupplier && requestedSupplier !== "ALL"
        ? registry.filter((code) => code.toUpperCase() === requestedSupplier)
        : registry;
    suppliers.forEach(s => this.logger.log(`[FlightSearch] supplier ${s} called for ${body.from}->${body.to} ${body.departureDate}`));
    const results = await Promise.allSettled(
      suppliers.map((code) => this.flightRegistry.get(code).search(body)),
    );

    const successful = results
      .filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<AzalAdapter["search"]>>> => result.status === "fulfilled")
      .map((result) => result.value);

    const failed = results
      .map((result, index) => ({ result, code: suppliers[index] }))
      .filter((item): item is { result: PromiseRejectedResult; code: string } => item.result.status === "rejected");

    for (const failure of failed) {
      this.logger.warn(`[FlightSearch] supplier ${failure.code} failed: ${failure.result.reason}`);
    }

    const flattened = successful.flatMap((result) =>
      result.flights.map((flight) => ({
        ...flight,
        // Stamped here rather than in every adapter so a new supplier only
        // has to report a `source` on its FlightSearchResult.
        source: flight.source ?? result.source,
      })),
    );
    // Markup boundary (§16): fare totals become PUBLIC prices, the supplier
    // price stays in the fare's `pricing` block — applied exactly once here,
    // so /request can reuse the same numbers without double-markup (§9).
    const flights = await this.applyFlightMarkup(flattened);
    const fares = successful.reduce((sum, result) => sum + result.summary.fares, 0);

    const perSupplier = suppliers.map((code, index) => {
      const r = results[index];
      const count = r.status === "fulfilled" ? r.value.summary.flights : 0;
      return `${code} flights=${count}`;
    });
    this.logger.log(
      `[SUPPLIER AGGREGATOR] ${perSupplier.join(" ")} TOTAL flights=${flights.length}`,
    );

    return {
      source: successful.map((result) => result.source).join(",") || "FLIGHTS",
      collectedAt: new Date().toISOString(),
      requested: body,
      summary: {
        optionSets: successful.reduce((sum, result) => sum + result.summary.optionSets, 0),
        flights: flights.length,
        fares,
      },
      flights,
      suppliers: successful.map((result) => ({
        source: result.source,
        summary: result.summary,
      })),
      errors: failed.map((failure) => ({
        source: failure.code,
        message: failure.result.reason instanceof Error
          ? failure.result.reason.message
          : String(failure.result.reason),
      })),
    };
  }

  @Post("calendar")
  async calendar(@Body() body: FlightCalendarRequest) {
    const result = await this.azal.calendar(body);
    // Markup boundary (§16): per-day min prices become PUBLIC (§9 — the same
    // SupplierPricingService rule the search fan-out uses). Phase 1 FX:
    // курс источника → convert-then-markup (fail-open browse).
    const source = result.source || "AZAL";
    const resolution = await this.pricing.resolveSafe(source, "flights");
    const fxByCurrency = new Map<string, FxRateInfo | null>();
    const fxFor = async (currency: string | null | undefined): Promise<FxRateInfo | null> => {
      if (!currency) return null;
      if (!fxByCurrency.has(currency)) {
        fxByCurrency.set(currency, await this.pricing.resolveFxSafe(source, currency));
      }
      return fxByCurrency.get(currency) ?? null;
    };
    const prices: Record<string, FlightCalendarDay> = {};
    for (const [date, day] of Object.entries(result.prices ?? {})) {
      prices[date] = {
        ...day,
        outbound: day.outbound
          ? { ...day.outbound, price: this.markupFlightPrice(day.outbound.price, resolution, await fxFor(day.outbound.price?.currency)) }
          : day.outbound,
        inbound: day.inbound
          ? { ...day.inbound, price: this.markupFlightPrice(day.inbound.price, resolution, await fxFor(day.inbound.price?.currency)) }
          : day.inbound,
      };
    }
    return { ...result, prices };
  }

  @Post("histograms")
  histograms(@Body() body: AzalHistogramRequest): Promise<AzalHistogramResult> {
    return this.azal.histograms(body);
  }

  // ── Markup boundary helpers (§16 / §9) ─────────────────────────────

  /** Public price for one fare/price object — supplier price preserved in `pricing`.
   *  Phase 1 FX: fx present → convert-then-markup (amount → AZN); нет fx → легаси.
   *  Mixed-currency RT combine: breakdown legs in DIFFERENT currencies are each
   *  converted to AZN by the supplier's own rate BEFORE summing
   *  (x AZN + y USD × rate) — never added raw — then ONE markup on the AZN
   *  total. Same-currency legs keep the adapter sum (exact) + single convert.
   *  Any non-AZN leg without a rate → legacy whole-fare path (fail-open
   *  browse; the money gate blocks commercial use of unconverted prices). */
  private async markupFlightFare(
    fare: FlightFare,
    resolution: ResolvedMarkup,
    fxFor: (currency: string | null | undefined) => Promise<FxRateInfo | null>,
  ): Promise<FlightFare> {
    if (fare.pricing) return fare;
    const legs = mixedBreakdownLegs(fare);
    if (legs) {
      const converted = await this.convertMixedLegsToAzn(legs, fxFor);
      if (converted) {
        const { pricing } = this.pricing.applyWithFx(resolution, converted.totalAzn, "AZN", null);
        return {
          ...fare,
          total: { ...fare.total, amount: Number(pricing.publicPrice.toString()), currency: "AZN" },
          base:
            converted.baseAzn != null
              ? { ...fare.base, amount: converted.baseAzn, currency: "AZN" }
              : fare.base,
          facilities: { ...fare.facilities, fxApplied: converted.fxApplied },
          pricing: this.pricing.toPricingJson(pricing, null),
        };
      }
    }
    const amount = fare.total?.amount;
    const currency = fare.total?.currency;
    // Gate E: zero/absent prices are not commercial money — left untouched.
    if (typeof amount !== "number" || amount <= 0 || !currency) return fare;
    const { pricing, fxJson } = this.pricing.applyWithFx(resolution, amount, currency, (await fxFor(currency)) ?? null);
    return {
      ...fare,
      total: { ...fare.total, amount: Number(pricing.publicPrice.toString()), currency: fxJson ? "AZN" : currency },
      pricing: this.pricing.toPricingJson(pricing, fxJson),
    };
  }

  /**
   * Convert each mixed-currency breakdown leg to AZN with the supplier's own
   * rate (cached per currency by the caller). Returns null when any non-AZN
   * leg has no rate — caller falls back to the legacy whole-fare path.
   */
  private async convertMixedLegsToAzn(
    legs: { outbound: MixedFareLeg; inbound: MixedFareLeg },
    fxFor: (currency: string | null | undefined) => Promise<FxRateInfo | null>,
  ): Promise<{
    totalAzn: number;
    baseAzn: number | null;
    fxApplied: Record<string, { sourceCurrency: string; rate: string; rateCode: string | null } | null>;
  } | null> {
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const distinct = [...new Set([legs.outbound.currency, legs.inbound.currency].map((c) => c.toUpperCase()))].filter(
      (c) => c !== "AZN",
    );
    const rates = new Map<string, FxRateInfo>();
    for (const cur of distinct) {
      const fx = await fxFor(legs.outbound.currency.toUpperCase() === cur ? legs.outbound.currency : legs.inbound.currency);
      if (!fx) return null;
      rates.set(cur, fx);
    }
    const toAzn = (amount: number, currency: string): number => {
      const cur = currency.toUpperCase();
      if (cur === "AZN") return amount;
      return r2(amount * Number(rates.get(cur)!.rate));
    };
    const fxApplied: Record<string, { sourceCurrency: string; rate: string; rateCode: string | null } | null> = {};
    for (const [key, leg] of Object.entries(legs) as Array<[string, MixedFareLeg]>) {
      const cur = leg.currency.toUpperCase();
      fxApplied[key] =
        cur === "AZN" ? null : { sourceCurrency: leg.currency, rate: rates.get(cur)!.rate.toString(), rateCode: rates.get(cur)!.rateCode };
    }
    const totalAzn = r2(toAzn(legs.outbound.amount, legs.outbound.currency) + toAzn(legs.inbound.amount, legs.inbound.currency));
    const ob = legs.outbound.base;
    const ib = legs.inbound.base;
    const baseAzn = ob != null && ob > 0 && ib != null && ib > 0
      ? r2(toAzn(ob, legs.outbound.currency) + toAzn(ib, legs.inbound.currency))
      : null;
    return { totalAzn, baseAzn, fxApplied };
  }

  private markupFlightPrice(price: FlightPrice | undefined, resolution: ResolvedMarkup, fx?: FxRateInfo | null): FlightPrice | undefined {
    if (!price || price.pricing) return price;
    const amount = price.amount;
    const currency = price.currency;
    if (typeof amount !== "number" || amount <= 0 || !currency) return price;
    const { pricing, fxJson } = this.pricing.applyWithFx(resolution, amount, currency, fx ?? null);
    return {
      ...price,
      amount: Number(pricing.publicPrice.toString()),
      currency: fxJson ? "AZN" : currency,
      pricing: this.pricing.toPricingJson(pricing, fxJson),
    };
  }

  /** One resolve per supplier source — N fares share a single rule lookup.
   *  FX — один lookup на (source, currency) (Map-кэш), convert-then-markup. */
  private async applyFlightMarkup<
    T extends { source?: string; fares?: FlightFare[] },
  >(flights: T[]): Promise<T[]> {
    const resolutions = new Map<string, ResolvedMarkup>();
    const fxByPair = new Map<string, FxRateInfo | null>();
    const out: T[] = [];
    for (const flight of flights) {
      if (!flight.fares?.length) {
        out.push(flight);
        continue;
      }
      const source = flight.source || "UNKNOWN";
      let resolution = resolutions.get(source);
      if (!resolution) {
        resolution = await this.pricing.resolveSafe(source, "flights");
        resolutions.set(source, resolution);
      }
      const fxFor = async (currency: string | null | undefined): Promise<FxRateInfo | null> => {
        if (!currency) return null;
        const pair = `${source}|${currency}`;
        if (!fxByPair.has(pair)) {
          fxByPair.set(pair, await this.pricing.resolveFxSafe(source, currency));
        }
        return fxByPair.get(pair) ?? null;
      };
      const marked = [];
      for (const fare of flight.fares) {
        marked.push(await this.markupFlightFare(fare, resolution, fxFor));
      }
      out.push({
        ...flight,
        fares: marked,
      });
    }
    return out;
  }
}
