import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { CategoryStatus } from "../../generated/prisma/enums";
import { PrismaService } from "../../prisma/prisma.service";
import { SecurityService } from "../../security/security.service";
import type { AuthUser } from "../../security/auth/auth.service";
import {
  CreateDirectoryEntryDto,
  ImportHotelsDto,
  UpdateDirectoryEntryDto,
} from "./hotel-directory.dto";
import { cleanHotelName, normalizeName } from "../catalog/hotel/hotel-identity";
import { AirportInputError, ensureGeoAirport } from "../geo/geo-airport-upsert";

export const HOTEL_DIRECTORY_TYPES = [
  "categories",
  "room-types",
  "placement-types",
  "meal-types",
  "view-types",
] as const;
export type HotelDirectoryType = (typeof HOTEL_DIRECTORY_TYPES)[number];

const MODEL_BY_TYPE: Record<HotelDirectoryType, string> = {
  categories: "hotelCategory",
  "room-types": "roomType",
  "placement-types": "placementType",
  "meal-types": "mealType",
  "view-types": "viewType",
};

const AUDIT_BY_TYPE: Record<HotelDirectoryType, string> = {
  categories: "HotelCategory",
  "room-types": "RoomType",
  "placement-types": "PlacementType",
  "meal-types": "MealType",
  "view-types": "ViewType",
};

interface DirectoryWhere {
  status?: CategoryStatus;
}

/**
 * Hotel reference directory service (Справочники → Отели).
 *
 * One generic implementation over the four classification tables
 * (categories / room-types / placement-types / meal-types). Entries are
 * standalone master data (no FK to Product); mutations go to
 * security.AuditLog. There is nothing to cascade on delete.
 */
@Injectable()
export class HotelDirectoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly security: SecurityService,
  ) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private model(type: HotelDirectoryType): any {
    return (this.prisma as unknown as Record<string, unknown>)[
      MODEL_BY_TYPE[type]
    ];
  }

  private async audit(
    actor: AuthUser | null | undefined,
    action: string,
    resource: string,
    resourceId: string | null,
    details?: unknown,
  ): Promise<void> {
    await this.security.audit(undefined, {
      userId: actor?.id ?? null,
      username: actor?.username ?? null,
      action,
      resource,
      resourceId,
      details:
        details === undefined
          ? undefined
          : (JSON.parse(JSON.stringify(details)) as Record<string, unknown>),
    });
  }

  async listHotels(query: { q?: string; country?: string; limit?: number }) {
    const where: Prisma.HotelWhereInput = {};
    if (query.q?.trim()) where.name = { contains: query.q.trim(), mode: "insensitive" };
    if (query.country?.trim()) {
      where.OR = [
        { countryCode: query.country.trim() },
        { countryName: { equals: query.country.trim(), mode: "insensitive" } },
      ];
    }
    const rows = await this.prisma.hotel.findMany({
      where,
      orderBy: [{ countryName: "asc" }, { cityName: "asc" }, { name: "asc" }],
      take: Math.min(query.limit ?? 5000, 20000),
      select: { id: true, name: true, countryCode: true, countryName: true, cityName: true, resortName: true, stars: true, categoryLabel: true },
    });
    return rows.map((row) => ({ ...row, suppliers: [] as string[] }));
  }

  async listAirports(status?: string) {
    const rows = await this.prisma.geoAirport.findMany({
      where: status ? { status: status as never } : undefined,
      include: { city: { include: { country: true } } },
    });
    return rows
      .map((row) => {
        const names = (row.names ?? {}) as Record<string, string>;
        const cityNames = (row.city?.names ?? {}) as Record<string, string>;
        const countryNames = (row.city?.country?.names ?? {}) as Record<string, string>;
        return {
          id: row.id,
          code: row.code,
          name: names.en || names.ru || row.code,
          countryCode: row.city?.country?.code ?? "",
          countryName: countryNames.en || countryNames.ru || "",
          cityName: cityNames.en || cityNames.ru || "",
          countryNameRu: countryNames.ru || countryNames.en || "",
          countryNameEn: countryNames.en || countryNames.ru || "",
          cityNameRu: cityNames.ru || cityNames.en || "",
          cityNameEn: cityNames.en || cityNames.ru || "",
          status: row.status,
        };
      })
      .sort((a, b) => a.countryName.localeCompare(b.countryName) || a.cityName.localeCompare(b.cityName) || a.code.localeCompare(b.code));
  }

  /**
   * Adds an airport to the one airport table (geo.GeoAirport) that the
   * request form and this directory read. The country and city are found by
   * code and name, or created.
   */
  async createAirport(
    input: { code: string; name?: string; countryCode?: string; countryName?: string; cityName?: string; countryNameRu?: string; countryNameEn?: string; cityNameRu?: string; cityNameEn?: string },
    actor?: AuthUser | null,
  ) {
    const code = String(input.code ?? "").trim().toUpperCase();
    if (!code) throw new BadRequestException("Airport code is required");
    if (await this.prisma.geoAirport.findUnique({ where: { code }, select: { id: true } })) {
      throw new ConflictException(`Airport code ${code} already exists`);
    }
    let created: { id: string; code: string };
    try {
      created = await ensureGeoAirport(this.prisma, { ...input, code });
    } catch (error) {
      if (error instanceof AirportInputError) throw new BadRequestException(error.message);
      throw error;
    }
    const row = (await this.listAirports()).find((airport) => airport.id === created.id)!;
    await this.audit(actor, "hotel_directory.airports.create", "GeoAirport", created.id, row);
    return row;
  }

  listServiceTypes(status?: string) {
    return this.prisma.serviceType.findMany({
      where: status ? { status: status as never } : undefined,
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
    });
  }

  async createServiceType(
    input: { code?: string; names?: { ru?: string; en?: string; az?: string }; name?: string; lang?: string; sortOrder?: number; status?: string },
    actor?: AuthUser | null,
  ) {
    const names: Record<string, string> = { ...(input.names ?? {}) } as Record<string, string>;
    const fallback = String(input.name ?? "").trim();
    if (fallback) names[(input.lang === "az" ? "az" : input.lang === "en" ? "en" : "ru")] = fallback;
    if (!names.ru && !names.en && !names.az) throw new ConflictException("Service type name is required");
    const code = (input.code?.trim() || `ST-${Date.now().toString(36)}`).toUpperCase();
    const row = await this.prisma.serviceType.create({
      data: {
        code,
        names: names as Prisma.InputJsonValue,
        sortOrder: input.sortOrder ?? 0,
        status: (input.status ?? "ACTIVE") as never,
      },
    });
    await this.audit(actor, "hotel_directory.service_types.create", "ServiceType", row.id, row);
    return row;
  }

  async createHotel(
    input: {
      name: string;
      countryName?: string;
      countryCode?: string;
      cityName?: string;
      resortName?: string;
      stars?: number | null;
      categoryLabel?: string | null;
    },
    actor?: AuthUser | null,
  ) {
    const name = cleanHotelName(String(input.name ?? "").trim());
    if (!name) throw new ConflictException("Hotel name is required");
    const normalizedName = normalizeName(name);
    const countryCode = String(input.countryCode ?? "").trim().toUpperCase();
    const countryName = String(input.countryName ?? "").trim();
    const cityName = String(input.cityName ?? "").trim();
    const hotel = await this.prisma.hotel.create({
      data: {
        name,
        normalizedName,
        countryCode,
        countryName,
        cityName,
        resortName: String(input.resortName ?? "").trim(),
        stars: typeof input.stars === "number" ? input.stars : null,
        categoryLabel: input.categoryLabel ?? null,
      },
      select: { id: true, name: true, countryCode: true, countryName: true, cityName: true, resortName: true, stars: true, categoryLabel: true },
    });
    await this.audit(actor, "hotel_directory.hotels.create", "Hotel", hotel.id, hotel);
    return { ...hotel, suppliers: [] as string[] };
  }

  async importHotels(
    fileBuffer: Buffer,
    body: ImportHotelsDto,
    actor?: AuthUser | null,
  ): Promise<{ imported: number; skipped: number; errors: string[] }> {
    const replaceExisting = body.replaceExisting === "true";
    const text = fileBuffer.toString("utf-8");
    // Strip BOM if present
    const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const lines = cleaned.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length === 0) {
      throw new BadRequestException("Empty file");
    }

    // Unified CSV field parser (handles quoted fields with doubled quotes)
    const parseCsvLine = (line: string): string[] => {
      const row: string[] = [];
      let current = "";
      let inQuotes = false;
      for (let j = 0; j < line.length; j++) {
        const ch = line[j];
        if (ch === '"') {
          if (inQuotes && line[j + 1] === '"') {
            current += '"';
            j++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === "," && !inQuotes) {
          row.push(current);
          current = "";
        } else {
          current += ch;
        }
      }
      row.push(current);
      return row;
    };

    // Find the header row: first line containing a known column name
    const knownHeaderCols = ["name", "name_ru", "name_en", "title", "code", "country_code", "city_name", "stars", "status"];
    let headerIdx = -1;
    let header: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseCsvLine(lines[i]).map((h) => h.trim().toLowerCase().replace(/"/g, ""));
      const hasKnown = knownHeaderCols.some((c) => parsed.includes(c));
      if (hasKnown && parsed.includes("name")) {
        headerIdx = i;
        header = parsed;
        break;
      }
    }
    if (headerIdx < 0) {
      throw new BadRequestException("Missing required column: name");
    }

    const colIndex = (name: string): number => header.indexOf(name);
    const getCol = (row: string[], name: string): string => {
      const idx = colIndex(name);
      return idx >= 0 ? (row[idx] ?? "").trim() : "";
    };
    const getNameCol = (row: string[]): string => {
      for (const candidate of ["name", "name_ru", "name_en", "title"]) {
        const v = getCol(row, candidate);
        if (v) return v;
      }
      return "";
    };

    let imported = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (let i = headerIdx + 1; i < lines.length; i++) {
      const line = lines[i];
      const row = parseCsvLine(line);

      const rowNum = i + 1;
      const name = cleanHotelName(getNameCol(row));
      if (!name) {
        skipped++;
        errors.push(`Row ${rowNum}: missing name`);
        continue;
      }

      const normalizedName = normalizeName(name);
      const countryCode = String(getCol(row, "country_code") ?? "").trim().toUpperCase();
      const countryName = String(getCol(row, "country_name") ?? "").trim();
      const cityName = String(getCol(row, "city_name") ?? "").trim();
      const resortName = String(getCol(row, "resort_name") ?? "").trim();
      const starsStr = String(getCol(row, "stars") ?? "").trim();
      const stars = starsStr ? Number(starsStr) : null;
      const categoryLabel = String(getCol(row, "category_label") ?? "").trim() || null;

      // Check for existing hotel by name + country + city
      const existing = replaceExisting
        ? await this.prisma.hotel.findFirst({
            where: {
              name,
              countryCode,
              cityName,
            },
            select: { id: true },
          })
        : null;

      try {
        if (existing && replaceExisting) {
          await this.prisma.hotel.update({
            where: { id: existing.id },
            data: {
              normalizedName,
              countryCode,
              countryName,
              cityName,
              resortName,
              stars: typeof stars === "number" ? stars : null,
              categoryLabel,
            },
          });
        } else if (existing) {
          skipped++;
          continue;
        } else {
          await this.prisma.hotel.create({
            data: {
              name,
              normalizedName,
              countryCode,
              countryName,
              cityName,
              resortName,
              stars: typeof stars === "number" ? stars : null,
              categoryLabel,
            },
          });
        }
        imported++;
      } catch (error) {
        skipped++;
        errors.push(`Row ${rowNum}: ${(error as Error).message}`);
      }
    }

    // Audit the bulk import
    await this.security.audit(undefined, {
      userId: actor?.id ?? null,
      username: actor?.username ?? null,
      action: "hotel_directory.hotels.import",
      resource: "Hotel",
      resourceId: null,
      details: { imported, skipped, errorCount: errors.length, replaceExisting },
    });

    return { imported, skipped, errors: errors.slice(0, 50) };
  }

  list(type: HotelDirectoryType, status?: string) {
    return this.model(type).findMany({
      where: status ? { status: status as CategoryStatus } : undefined,
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
    });
  }

  async get(type: HotelDirectoryType, idOrCode: string) {
    const delegate = this.model(type);
    const entry =
      (await delegate.findUnique({ where: { id: idOrCode } })) ??
      (await delegate.findUnique({
        where: { code: idOrCode.toUpperCase() },
      }));
    if (!entry) {
      throw new NotFoundException(`${AUDIT_BY_TYPE[type]} ${idOrCode} not found`);
    }
    return entry;
  }

  async create(
    type: HotelDirectoryType,
    dto: CreateDirectoryEntryDto,
    actor?: AuthUser | null,
  ) {
    try {
      const entry = await this.model(type).create({
        data: {
          code: dto.code.toUpperCase(),
          names: dto.names as unknown as Prisma.InputJsonValue,
          sortOrder: dto.sortOrder ?? 0,
          status: dto.status ?? "ACTIVE",
          createdBy: actor?.id ?? null,
        },
      });
      await this.audit(
        actor,
        `hotel_directory.${type}.create`,
        AUDIT_BY_TYPE[type],
        entry.id,
        entry,
      );
      return entry;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ConflictException(
          `${AUDIT_BY_TYPE[type]} code ${dto.code} already exists`,
        );
      }
      throw error;
    }
  }

  async update(
    type: HotelDirectoryType,
    id: string,
    dto: UpdateDirectoryEntryDto,
    actor?: AuthUser | null,
  ) {
    const delegate = this.model(type);
    const existing = await delegate.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`${AUDIT_BY_TYPE[type]} ${id} not found`);
    }
    const entry = await delegate.update({
      where: { id },
      data: {
        ...(dto.names !== undefined
          ? { names: dto.names as unknown as Prisma.InputJsonValue }
          : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        updatedBy: actor?.id ?? null,
      },
    });
    await this.audit(
      actor,
      `hotel_directory.${type}.update`,
      AUDIT_BY_TYPE[type],
      id,
      { before: existing, after: entry },
    );
    return entry;
  }

  async remove(
    type: HotelDirectoryType,
    id: string,
    actor?: AuthUser | null,
  ) {
    const delegate = this.model(type);
    const existing = await delegate.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`${AUDIT_BY_TYPE[type]} ${id} not found`);
    }
    await delegate.delete({ where: { id } });
    await this.audit(
      actor,
      `hotel_directory.${type}.delete`,
      AUDIT_BY_TYPE[type],
      id,
      existing,
    );
    return { deleted: true, id };
  }

  async search(query: string, type?: string, status?: string) {
    const q = query.trim();
    if (q.length < 2) {
      return { categories: [], "room-types": [], "placement-types": [], "meal-types": [] };
    }
    const types: HotelDirectoryType[] =
      type && (HOTEL_DIRECTORY_TYPES as readonly string[]).includes(type)
        ? [type as HotelDirectoryType]
        : [...HOTEL_DIRECTORY_TYPES];
    const where = {
      ...(status ? { status: status as CategoryStatus } : {}),
      OR: [
        { code: { contains: q.toUpperCase() } },
        { names: { string_contains: q } },
      ],
    };
    const out: Record<string, unknown[]> = {};
    await Promise.all(
      types.map(async (t) => {
        out[t] = await this.model(t).findMany({
          where,
          take: 25,
          orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
        });
      }),
    );
    return {
      categories: out.categories ?? [],
      "room-types": out["room-types"] ?? [],
      "placement-types": out["placement-types"] ?? [],
      "meal-types": out["meal-types"] ?? [],
    };
  }
}
