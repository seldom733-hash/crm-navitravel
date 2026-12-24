/**
 * One airport table for the whole CRM: geo.GeoAirport.
 *
 * The hotel directory used to write new airports into the legacy
 * catalog.Airport table, while the request form and the directory list read
 * geo.GeoAirport, so an airport added there never showed up in a request.
 * Both now go through ensureGeoAirport(); importLegacyAirports() moves the
 * airports that exist only in the legacy table (run by `npm run seed:geo`).
 */
import type { PrismaClient } from "../../generated/prisma/client";

type Db = Pick<PrismaClient, "geoCountry" | "geoCity" | "geoAirport" | "airport">;

export interface AirportInput {
  code: string;
  name?: string | null;
  countryCode?: string | null;
  countryName?: string | null;
  countryNameRu?: string | null;
  countryNameEn?: string | null;
  cityName?: string | null;
  cityNameRu?: string | null;
  cityNameEn?: string | null;
}

export class AirportInputError extends Error {}

const clean = (value: string | null | undefined) => String(value ?? "").trim();
const same = (a: unknown, b: string) => typeof a === "string" && b !== "" && a.trim().toLocaleLowerCase() === b.toLocaleLowerCase();

/** City code in the style of the geo seed: "SAINT_PETERSBURG". */
export function cityCodeFrom(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Finds or creates the country and city, then creates the airport in
 * geo.GeoAirport. Returns the airport and whether it was created now.
 */
export async function ensureGeoAirport(db: Db, input: AirportInput): Promise<{ id: string; code: string; created: boolean }> {
  const code = clean(input.code).toUpperCase();
  if (!code) throw new AirportInputError("Airport code is required");
  const existing = await db.geoAirport.findUnique({ where: { code }, select: { id: true, code: true } });
  if (existing) return { ...existing, created: false };

  const countryCode = clean(input.countryCode).toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)) throw new AirportInputError("Country code (ISO, two letters) is required");
  const countryRu = clean(input.countryNameRu) || clean(input.countryName);
  const countryEn = clean(input.countryNameEn) || clean(input.countryName) || countryRu;
  const country = (await db.geoCountry.findUnique({ where: { code: countryCode }, select: { id: true } }))
    ?? (await db.geoCountry.create({ data: { code: countryCode, names: { ru: countryRu || countryEn || countryCode, en: countryEn || countryCode, az: countryEn || countryCode } }, select: { id: true } }));

  const cityRu = clean(input.cityNameRu) || clean(input.cityName);
  const cityEn = clean(input.cityNameEn) || clean(input.cityName) || cityRu;
  if (!cityRu && !cityEn) throw new AirportInputError("City is required");
  const cities = await db.geoCity.findMany({ where: { countryId: country.id }, select: { id: true, names: true } });
  let city = cities.find((c) => {
    const names = (c.names ?? {}) as Record<string, unknown>;
    return same(names.en, cityEn) || same(names.ru, cityRu) || same(names.az, cityEn);
  });
  if (!city) {
    const base = cityCodeFrom(cityEn) || `${countryCode}_${code}`;
    const taken = await db.geoCity.findUnique({ where: { code: base }, select: { id: true } });
    city = await db.geoCity.create({
      data: { code: taken ? `${base}_${countryCode}` : base, countryId: country.id, names: { ru: cityRu || cityEn, en: cityEn, az: cityEn } },
      select: { id: true, names: true },
    });
  }

  const name = clean(input.name) || code;
  const airport = await db.geoAirport.create({
    data: { code, cityId: city.id, names: { ru: name, en: name, az: name } },
    select: { id: true, code: true },
  });
  return { ...airport, created: true };
}

/** Copies airports that exist only in the legacy catalog.Airport table. Idempotent. */
export async function importLegacyAirports(db: Db): Promise<{ imported: number; skipped: string[] }> {
  const legacy = await db.airport.findMany({ orderBy: { code: "asc" } });
  let imported = 0;
  const skipped: string[] = [];
  for (const row of legacy) {
    try {
      const result = await ensureGeoAirport(db, row);
      if (result.created) imported += 1;
    } catch (error) {
      if (error instanceof AirportInputError) skipped.push(`${row.code}: ${error.message}`);
      else throw error;
    }
  }
  return { imported, skipped };
}
