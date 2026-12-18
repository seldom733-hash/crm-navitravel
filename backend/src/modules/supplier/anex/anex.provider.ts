import { Injectable, Logger } from "@nestjs/common";

/**
 * ANEX Provider Layer — the shared technical connection to webapi.anextour.az
 * (HTTP client, dictionary cache, STATE resolution). Category adapters
 * (AnexAdapter = tours, AnexHotelAdapter = hotels) consume this provider and
 * contain only category-specific request building and normalization — they
 * never talk to the upstream directly (prompt §2/§3: Provider = technical
 * connection, Adapter = category transformation).
 *
 * Verified live (2026-09): plain HTTPS GET, no browser session, no captcha,
 * no cookies.
 */

/** ANEX STATEINC → ISO-2 (from /samo/searchtour/States live capture). */
export const ANEX_STATEINC_TO_ISO: Record<string, string> = {
  "3": "TR", "11": "EG", "34": "AE", "134": "TH", "137": "LK", "46": "AT",
  "98": "GE", "118": "IN", "114": "ID", "92": "ES", "21": "IT", "10": "KZ",
  "73": "CN", "152": "MU", "155": "MY", "176": "MV", "85": "SC", "91": "SG",
  "7": "UZ", "32": "FR", "64": "QA",
};

export const ANEX_BASE_URL = process.env.ANEX_BASE_URL || "https://webapi.anextour.az";
export const ANEX_SITE_URL = "https://anextour.az";
/** Baku — the only departure town the AZ market serves (verified). */
export const ANEX_TOWNFROMINC = "2149";
/** Hotels SPA constants (HOTELS_TOWN_FROM_INC / HOTELS_STATE_FROM_INC). */
export const HOTEL_TOWNFROM = "1";
export const HOTEL_STATEFROM = "16";
/** CURRENCY=26 → AZN (envCurrencyAznInc on the supplier site). */
export const ANEX_CURRENCY_INC = "26";
export const ANEX_SEARCH_MODE = "b2c";
/** 500 rows per PRICE_PAGE page (verified), cap pages to bound latency. */
export const ANEX_PAGE_SIZE = 500;
export const ANEX_MAX_PAGES = 5;
const ANEX_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const DICT_TTL_MS = 30 * 60 * 1000;
const STATES_TTL_MS = 24 * 60 * 60 * 1000;
/** ANEX/WAF bans the IP on bursts: serialize requests and keep a polite gap. */
const ANEX_MIN_REQUEST_INTERVAL_MS = 800;
/** HTTP 403 «Access from this IP address is temporarily restricted» — cooldown. */
const ANEX_IP_COOLDOWN_MS = 10 * 60 * 1000;

export interface AnexState {
  id: number;
  name: string;
  nameAlt: string;
  stateISO: string;
}

export interface AnexTown {
  id: number;
  name: string;
  nameAlt?: string;
  region?: string;
  regionKey?: number;
}

export interface AnexStar {
  id: number;
  name: string;
}

export interface AnexHotel {
  id: number;
  name: string;
  starKey?: number;
  star?: string;
  townKey?: number | string;
}

export interface AnexTourProgram {
  id: number;
  name: string;
  gdsTransport?: number | string;
  gdsHotel?: number | string;
  withRegularFreight?: number | string;
}

/**
 * Resolved hotel-category filter shared by the tour and hotel adapters.
 * - ids:     native STARLIST ids sent to /search (server-side filter)
 * - numbers: precise star counts ("5*" → 5) checked against row.starName
 * - labels:  exact dictionary group labels ("5* / HV1", "Boutique")
 * - hv1:     the requested label explicitly includes HV-1
 */
export interface AnexStarFilter {
  ids: string[];
  numbers: Set<number>;
  labels: Set<string>;
  hv1: boolean;
}

/** Normalize a dictionary label for comparisons ("5* / HV1" → "5* / hv1"). */
export function normStarLabel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ");
}

/**
 * Precise star count from a supplier star label: "5 *****" → 5, "4 ****+" → 4,
 * "2.0" → 2; null for non-categories ("HV-1", "SPECIAL CLASS", "-").
 * Used to verify ANEX's own STARLIST response, which is not exact
 * (STARLIST=10010 was observed returning a 4* row).
 */
export function anexStarNumber(value: string | undefined): number | null {
  const m = (value ?? "").trim().match(/^([1-5])(?:\s|\*|\.|$)/);
  return m ? parseInt(m[1], 10) : null;
}

// ── Shared pure helpers (used by both category adapters) ────────────────

export function normName(s: string): string {
  return s.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]/gi, "");
}

export function toCompactDate(iso: string): string {
  return iso.replace(/-/g, "").slice(0, 8);
}

export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDays(iso: string, days: number): string {
  const d = new Date(iso);
  d.setDate(d.getDate() + days);
  return toIsoDate(d);
}

/**
 * ANEX Provider: single HTTP client + dictionary cache shared by every
 * category adapter of the ANEX provider (prompt §3: reuse auth/headers/
 * timeout/error-handling; dictionary caches are shared across categories —
 * tour and hotel searches hit the same States/Towns/Stars dictionaries).
 */
@Injectable()
export class AnexProvider {
  private readonly logger = new Logger(AnexProvider.name);
  private readonly cache = new Map<string, { at: number; value: unknown }>();
  private lastRequestAt = 0;
  private requestQueue: Promise<unknown> = Promise.resolve();
  private blockedUntil = 0;
  private blockedWarnedAt = 0;

  /** One in-flight request at a time, with a minimum gap between requests. */
  private pacedFetch(url: string): Promise<Response> {
    const run = async (): Promise<Response> => {
      const gap = ANEX_MIN_REQUEST_INTERVAL_MS - (Date.now() - (this.lastRequestAt ?? 0));
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      this.lastRequestAt = Date.now();
      return fetch(url, {
        headers: {
          "User-Agent": ANEX_USER_AGENT,
          Accept: "application/json, text/plain, */*",
          "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.7",
          Referer: `${ANEX_SITE_URL}/`,
        },
        signal: AbortSignal.timeout(60_000),
      });
    };
    const previous = this.requestQueue ?? Promise.resolve();
    const next = previous.then(run, run);
    this.requestQueue = next.then(() => undefined, () => undefined);
    return next as Promise<Response>;
  }

  async fetchJson<T>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
    const blockedUntil = this.blockedUntil ?? 0;
    if (Date.now() < blockedUntil) {
      const seconds = Math.ceil((blockedUntil - Date.now()) / 1000);
      throw new Error(`ANEX temporarily unavailable (HTTP 403 IP restriction, retry after ${seconds}s)`);
    }
    const qs = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join("&");
    const url = `${ANEX_BASE_URL}${path}?${qs}`;
    // ANEX rate-limits the IP with HTTP 429 during/after heavy syncs (observed
    // 2026-10-18 after a 34k-offer Turkey sync: 429 persisted >10 min). Retry
    // with backoff instead of failing the whole sync; keep the retries bounded
    // (20s/60s) so user-facing searches never hang indefinitely.
    const backoffMs = [20_000, 60_000];
    for (let attempt = 0; ; attempt++) {
      const res = await this.pacedFetch(url);
      if (res.status === 403) {
        // Cloudflare IP ban: retrying makes it worse, so open a circuit breaker.
        this.blockedUntil = Date.now() + ANEX_IP_COOLDOWN_MS;
        if (Date.now() - (this.blockedWarnedAt ?? 0) > ANEX_IP_COOLDOWN_MS) {
          this.blockedWarnedAt = Date.now();
          this.logger?.warn(
            `ANEX HTTP 403 for ${path}: IP temporarily restricted — pausing all ANEX requests for ${ANEX_IP_COOLDOWN_MS / 1000}s`,
          );
        }
        throw new Error(
          `ANEX HTTP 403 for ${path} — IP temporarily restricted; retry after ${ANEX_IP_COOLDOWN_MS / 1000}s`,
        );
      }
      if (res.status !== 429 || attempt >= backoffMs.length) {
        if (!res.ok) {
          throw new Error(`ANEX HTTP ${res.status} for ${path}`);
        }
        const text = await res.text();
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new Error(`ANEX non-JSON response for ${path}: ${text.slice(0, 120)}`);
        }
      }
      // HTTP 429 — rate-limited: wait out the window and retry.
      await new Promise((r) => setTimeout(r, backoffMs[attempt]!));
    }
  }

  async cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
    const value = await load();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  // ── Dictionaries (shared by tours and hotels categories) ──────────────

  states(): Promise<AnexState[]> {
    return this.cached("states", STATES_TTL_MS, () =>
      this.fetchJson<AnexState[]>("/samo/searchtour/States", { TOWNFROMINC: ANEX_TOWNFROMINC }),
    );
  }

  /** Tour programs with supplier-owned GDS/block flags. */
  tours(stateInc: string): Promise<AnexTourProgram[]> {
    return this.cached(`tours:${stateInc}`, DICT_TTL_MS, () =>
      this.fetchJson<AnexTourProgram[]>("/samo/searchtour/Tours", {
        TOWNFROMINC: ANEX_TOWNFROMINC,
        STATEINC: stateInc,
      }),
    );
  }

  /**
   * Hotels country dictionary — SEPARATE from the tour one (verified live):
   * /samo/searchtour/States serves 21 countries (no AZ, and every
   * /samo/searchtour/{Stars,Towns,Hotels}?STATEINC=16 answers HTTP 500),
   * while /samo/searchhotel/States serves 52 (AZ=16, CH, KE, RU, GR, CY…)
   * with the same stateISO field. Both dictionaries are shaped identically.
   */
  hotelStates(): Promise<AnexState[]> {
    return this.cached("hotelStates", STATES_TTL_MS, () =>
      this.fetchJson<AnexState[]>("/samo/searchhotel/States", {
        LANG: "ru",
        topCount: "5",
        TOWNFROMINC: HOTEL_TOWNFROM,
        STATEFROM: HOTEL_STATEFROM,
      }),
    );
  }

  towns(stateInc: string): Promise<AnexTown[]> {
    return this.cached(`towns:${stateInc}`, DICT_TTL_MS, () =>
      this.fetchJson<AnexTown[]>("/samo/searchtour/Towns", {
        STATEINC: stateInc,
        TOWNFROMINC: ANEX_TOWNFROMINC,
        LANG: "ru",
      }),
    );
  }

  stars(stateInc: string): Promise<AnexStar[]> {
    return this.cached(`stars:${stateInc}`, DICT_TTL_MS, () =>
      this.fetchJson<AnexStar[]>("/samo/searchtour/Stars", {
        STATEINC: stateInc,
        TOWNFROMINC: ANEX_TOWNFROMINC,
        LANG: "ru",
      }),
    );
  }

  /**
   * Hotels star dictionary (/samo/searchhotel/Stars?STATEFROM=16&STATEINC=…):
   * the tour Stars dictionary answers HTTP 500 for hotel-only countries
   * (AZ) and — even where it answers — carries different group ids than the
   * hotels rows' groupStarInc. Verified: TR → 8 groups (2..5*, -), AZ → 3.
   */
  hotelStars(stateInc: string): Promise<AnexStar[]> {
    return this.cached(`hotelStars:${stateInc}`, DICT_TTL_MS, () =>
      this.fetchJson<AnexStar[]>("/samo/searchhotel/Stars", {
        LANG: "ru",
        topCount: "5",
        TOWNFROMINC: HOTEL_TOWNFROM,
        STATEFROM: HOTEL_STATEFROM,
        STATEINC: stateInc,
      }),
    );
  }

  /**
   * Hotels town dictionary (/samo/searchhotel/Towns?STATEFROM=16&STATEINC=…)
   * — same reason as hotelStars: /samo/searchtour/Towns is tour-scoped.
   */
  hotelTowns(stateInc: string): Promise<AnexTown[]> {
    return this.cached(`hotelTowns:${stateInc}`, DICT_TTL_MS, () =>
      this.fetchJson<AnexTown[]>("/samo/searchhotel/Towns", {
        LANG: "ru",
        topCount: "5",
        TOWNFROMINC: HOTEL_TOWNFROM,
        STATEFROM: HOTEL_STATEFROM,
        STATEINC: stateInc,
      }),
    );
  }

  hotels(stateInc: string): Promise<AnexHotel[]> {
    return this.cached(`hotels:${stateInc}`, DICT_TTL_MS, () =>
      this.fetchJson<AnexHotel[]>("/samo/searchtour/Hotels", {
        SEARCH_MODE: ANEX_SEARCH_MODE,
        STATEINC: stateInc,
        TOWNFROMINC: ANEX_TOWNFROMINC,
        LANG: "ru",
      }),
    );
  }

  // ── STATE resolution (shared geography mapping) ───────────────────────

  /** Resolve a supplier-neutral country (ISO-2 or ru/en name) → STATEINC. */
  async resolveState(candidate?: string): Promise<AnexState> {
    return this.resolveStateIn(await this.states(), candidate);
  }

  /**
   * Same resolution against the HOTELS country dictionary. The hotel
   * adapter must never call resolveState() (tour dictionary): for AZ it
   * throws "supplier serves: Турция, Египет, …" — 52 hotel countries vs 21
   * tour countries, disjoint id spaces in places (verified live).
   */
  async resolveHotelState(candidate?: string): Promise<AnexState> {
    return this.resolveStateIn(await this.hotelStates(), candidate);
  }

  private resolveStateIn(states: AnexState[], candidate?: string): AnexState {
    if (!candidate?.trim()) {
      throw new Error(
        `ANEX: UNSUPPORTED query — country/destination is required (serves: ${states
          .map((s) => s.name)
          .join(", ")})`,
      );
    }
    const raw = candidate.trim();
    if (/^[A-Za-z]{2}$/.test(raw)) {
      const iso = raw.toUpperCase();
      const hit = states.find((s) => s.stateISO === iso);
      if (hit) return hit;
    }
    const wanted = normName(raw);
    const hit =
      states.find((s) => normName(s.name) === wanted) ??
      states.find((s) => normName(s.nameAlt ?? "") === wanted) ??
      states.find((s) => normName(s.name).includes(wanted) || wanted.includes(normName(s.name)));
    if (!hit) {
      throw new Error(
        `ANEX: UNSUPPORTED destination "${candidate}" — supplier serves: ${states
          .map((s) => s.name)
          .join(", ")}`,
      );
    }
    return hit;
  }

  /**
   * resolveState that also accepts a resort/city label ("Султанахмет-Фатих",
   * "Бодрум" — what price-calendar carries as destination). Falls back to
   * probing the (cached) per-state Towns dictionaries until the town matches.
   */
  async resolveStateFlexible(candidate?: string): Promise<AnexState> {
    if (!candidate?.trim()) return this.resolveState(candidate);
    try {
      return await this.resolveState(candidate);
    } catch {
      // not a country — fall through to the town probe
    }
    const wanted = normName(candidate);
    const states = await this.states();
    for (const s of states) {
      const towns = await this.towns(String(s.id)).catch(() => [] as AnexTown[]);
      const hit = towns.find(
        (t) => normName(t.name) === wanted || normName(t.region ?? "") === wanted,
      );
      if (hit) return s;
    }
    return this.resolveState(candidate); // rethrow the descriptive error
  }

  /**
   * resolveHotelState that also accepts a resort/city label (what hotel
   * offers carry as destination — regionName/hotelTownName/townName).
   * Probes the HOTELS dictionaries (hotelStates + hotelTowns) — never the
   * tour ones (disjoint id spaces).
   */
  async resolveHotelStateFlexible(candidate?: string): Promise<AnexState> {
    if (!candidate?.trim()) return this.resolveHotelState(candidate);
    try {
      return await this.resolveHotelState(candidate);
    } catch {
      // not a country — fall through to the hotel-town probe
    }
    const wanted = normName(candidate);
    const states = await this.hotelStates();
    for (const s of states) {
      const towns = await this.hotelTowns(String(s.id)).catch(() => [] as AnexTown[]);
      const hit = towns.find(
        (t) => normName(t.name) === wanted || normName(t.region ?? "") === wanted,
      );
      if (hit) return s;
    }
    return this.resolveHotelState(candidate); // rethrow the descriptive error
  }
}
