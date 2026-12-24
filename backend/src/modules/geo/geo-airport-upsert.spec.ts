import { AirportInputError, cityCodeFrom, ensureGeoAirport, importLegacyAirports } from "./geo-airport-upsert";

function fakeDb(legacy: Array<Record<string, string | undefined>> = []) {
  const countries = [{ id: "c-tr", code: "TR" }];
  const cities: Array<{ id: string; code: string; countryId: string; names: Record<string, string> }> = [
    { id: "ci-ist", code: "ISTANBUL", countryId: "c-tr", names: { ru: "Стамбул", en: "Istanbul", az: "İstanbul" } },
  ];
  const airports: Array<{ id: string; code: string; cityId: string }> = [{ id: "a-ist", code: "IST", cityId: "ci-ist" }];
  let n = 0;
  return {
    state: { countries, cities, airports },
    geoAirport: {
      findUnique: async ({ where }: { where: { code: string } }) => airports.find((a) => a.code === where.code) ?? null,
      create: async ({ data }: { data: { code: string; cityId: string } }) => { const row = { id: `a${++n}`, ...data }; airports.push(row); return row; },
    },
    geoCountry: {
      findUnique: async ({ where }: { where: { code: string } }) => countries.find((c) => c.code === where.code) ?? null,
      create: async ({ data }: { data: { code: string } }) => { const row = { id: `c${++n}`, code: data.code }; countries.push(row); return row; },
    },
    geoCity: {
      findMany: async ({ where }: { where: { countryId: string } }) => cities.filter((c) => c.countryId === where.countryId),
      findUnique: async ({ where }: { where: { code: string } }) => cities.find((c) => c.code === where.code) ?? null,
      create: async ({ data }: { data: { code: string; countryId: string; names: Record<string, string> } }) => { const row = { id: `ci${++n}`, ...data }; cities.push(row); return row; },
    },
    airport: { findMany: async () => legacy },
  };
}

describe("one airport table", () => {
  it("makes seed-style city codes", () => {
    expect(cityCodeFrom("Saint Petersburg")).toBe("SAINT_PETERSBURG");
    expect(cityCodeFrom("Chișinău")).toBe("CHISINAU");
  });

  it("adds an airport to an existing city, matched by name", async () => {
    const db = fakeDb();
    const res = await ensureGeoAirport(db as never, { code: "saw", name: "Sabiha Gökçen", countryCode: "tr", cityNameRu: "Стамбул" });
    expect(res.created).toBe(true);
    expect(db.state.airports.find((a) => a.code === "SAW")?.cityId).toBe("ci-ist");
    expect(db.state.cities).toHaveLength(1);
  });

  it("creates the missing country and city", async () => {
    const db = fakeDb();
    await ensureGeoAirport(db as never, { code: "PRG", countryCode: "CZ", countryNameRu: "Чехия", countryNameEn: "Czechia", cityNameRu: "Прага", cityNameEn: "Prague" });
    expect(db.state.countries.map((c) => c.code)).toContain("CZ");
    expect(db.state.cities.find((c) => c.code === "PRAGUE")?.names).toEqual({ ru: "Прага", en: "Prague", az: "Prague" });
  });

  it("rejects input without a country or a city", async () => {
    const db = fakeDb();
    await expect(ensureGeoAirport(db as never, { code: "XXX", cityNameEn: "X" })).rejects.toBeInstanceOf(AirportInputError);
    await expect(ensureGeoAirport(db as never, { code: "XXX", countryCode: "TR" })).rejects.toBeInstanceOf(AirportInputError);
  });

  it("imports legacy airports once", async () => {
    const legacy = [
      { code: "IST", countryCode: "TR", cityNameEn: "Istanbul" },
      { code: "ADB", countryCode: "TR", cityNameRu: "Измир", cityNameEn: "Izmir", name: "Adnan Menderes" },
    ];
    const db = fakeDb(legacy);
    expect(await importLegacyAirports(db as never)).toEqual({ imported: 1, skipped: [] });
    expect(await importLegacyAirports(db as never)).toEqual({ imported: 0, skipped: [] });
  });
});
