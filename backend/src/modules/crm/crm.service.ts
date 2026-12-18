import { Injectable, ForbiddenException } from "@nestjs/common";
import { Prisma, type CustomerType, type EntityStatus } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { EventBusService } from "../../eventbus/eventbus.service";
import { DomainEvents, type CustomerEventPayload, type PartnerEventPayload } from "../../eventbus/domain-events";
import { IdsService } from "../../shared/ids.service";
import { ConflictError, NotFoundError } from "../../shared/errors";
import { parseDateParam } from "../../shared/date-param";
import { normalizeEmail } from "../../shared/field-validation";
import { normalizePhoneE164 } from "../../shared/phone/phone";
import { findCustomerIdsByCanonicalPhone } from "../../shared/customer-resolver/customer-resolver";
import { isUniqueViolation } from "../../shared/prisma-errors";
import { normalizeInitialNote } from "../operational-notes/operational-notes.types";
import { DEFAULT_SUPPLIER_FX_RATES } from "../../shared/supplier-fx-defaults";
import type { Actor } from "../finance/supplier-fx-rate.service";

import { buildSortClause, type SortDirection } from '../../shared/sort';

export interface CreateCustomerInput {
  type?: CustomerType;
  firstName?: string;
  lastName?: string;
  companyName?: string;
  email: string;
  phone?: string;
  initialNote?: string;
}

export interface UpdateCustomerInput {
  firstName?: string;
  lastName?: string;
  companyName?: string;
  phone?: string;
  status?: EntityStatus;
}

export interface CreateContactInput {
  name: string;
  email?: string;
  phone?: string;
  role?: string;
}

export interface CustomerListQuery {
  search?: string;
  status?: string;
  customerType?: string;
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDirection?: string;
  dateFrom?: string;
  dateTo?: string;
  entitled?: string;  // 'true' = filter to partners with marketplace entitlement
}

export interface EnsureBuyerCustomerInput {
  /** Canonical identity key (нормализованный email) — deterministic match. */
  email: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  actorUserId?: string;
}

export interface CreateOrLinkPartnerInput {
  /** Display name (brand). НЕ identity-ключ (no merge по имени). */
  name: string;
  /** INDIVIDUAL — канонический ключ (нормализованный email). */
  contactEmail?: string;
  /** COMPANY — канонический ключ (регистрационный номер). */
  registrationNumber?: string;
  taxId?: string;
  companyId?: string;
  /** Authoritative country (2-letter code) — системная identity, не locale-значение. */
  countryCode?: string;
  actorUserId?: string;
}

/**
 * CRM (mini, Phase 1) — единственный владелец клиентских мастер-данных
 * (Customer/Contact/Company/Partner/Supplier). Order/Booking хранят только customerId.
 * Публикует: CustomerCreated, CustomerUpdated.
 */
@Injectable()
export class CrmService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ids: IdsService,
    private readonly eventBus: EventBusService,
  ) {}

  // ── M4.6 (§11) identity-race hardening ────────────────────────────────────

  /**
   * M4.6 (§11, ADR-0016): advisory-lock сериализация конкурентного создания
   * Customer по identity-ключам (canonical phone, email). Все 4 creation-path
   * делают check-then-create; без лока две параллельные транзакции проходят
   * проверку одновременно → дубль владельца телефона либо raw P2002 (HTTP 500).
   * pg_advisory_xact_lock удерживается до конца tx: второй транзактор ждёт
   * первый и, прочитав закоммиченную строку после захвата лока, уходит в
   * штатную ветку conflict/reuse. Порядок захвата фиксирован (phone → email),
   * чтобы исключить lock-order deadlock.
   */
  private async lockCustomerIdentityKeys(
    tx: Prisma.TransactionClient,
    keys: { email?: string | null; canonicalPhone?: string | null },
  ): Promise<void> {
    // `IS NULL` → boolean-результат (void-столбец не десериализуется в Prisma);
    // выражение вычисляется обязательно — лок захватывается до выхода из SELECT.
    if (keys.canonicalPhone) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('crm.customer.phone'), hashtext(${keys.canonicalPhone})) IS NULL AS locked`;
    }
    if (keys.email) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('crm.customer.email'), hashtext(${keys.email})) IS NULL AS locked`;
    }
  }

  /**
   * M4.6 (§11): «Do not return HTTP 500 for an expected concurrent identity
   * race» — unique violation (P2002: email/phone/code collision, просочившийся
   * мимо advisory-лока) превращается в контролируемый ConflictError → 409.
   */
  private rethrowIdentityRace(error: unknown): never {
    if (isUniqueViolation(error)) {
      throw new ConflictError("Concurrent identity race — record already exists");
    }
    throw error;
  }

  // ── Customer ───────────────────────────────────────────────────────────────

  async createCustomer(input: CreateCustomerInput, actor?: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const canonicalPhone = normalizePhoneE164(input.phone);
      // M4.6: лок ДО проверок — check-then-create атомарен относительно
      // конкурентных созданий с теми же identity-ключами.
      await this.lockCustomerIdentityKeys(tx, { email: input.email, canonicalPhone });

      const existing = await tx.customer.findUnique({ where: { email: input.email }, select: { id: true } });
      if (existing) throw new ConflictError(`Customer with email ${input.email} already exists`);

      // M4.2 (ADR-0016): duplicate-prevention guard по canonical телефону —
      // явное создание НЕ должно плодить второго владельца номера (reject,
      // не link: staff-команда create — это новый record, существующий
      // ищется через поиск/link, слияние невозможно по построению).
      if (canonicalPhone) {
        const phoneOwners = await findCustomerIdsByCanonicalPhone(tx, canonicalPhone);
        if (phoneOwners.length > 0) {
          throw new ConflictError(`Customer with phone ${input.phone} already exists`);
        }
      }

      const code = await this.ids.nextCode(tx, "CUS");
      const customer = await tx
        .customer.create({
          data: {
            code,
            type: input.type ?? "PERSON",
            firstName: input.firstName ?? null,
            lastName: input.lastName ?? null,
            companyName: input.companyName ?? null,
            email: input.email,
            phone: input.phone ?? null,
            phoneCanonical: canonicalPhone,
            status: "ACTIVE",
            version: 1,
          },
          select: { id: true, code: true, type: true, firstName: true, lastName: true, companyName: true, email: true, status: true },
        })
        .catch((error) => this.rethrowIdentityRace(error));

      await tx.customerHistory.create({
        data: {
          customerId: customer.id,
          action: "created",
          to: "ACTIVE",
          actorId: actor ?? null,
          actorName: actor ?? null,
          comment: "Клиент создан (CRM Center)",
        },
      });

      // STRICT REVIEW FIX (PII minimization): email убран из payload — у
      // CustomerCreated НЕТ consumer-ов, email остаётся в CRM master-data (по
      // customerId можно прочитать по ID, ADR-0001). Payload: canonical refs.
      const eventId = await this.eventBus.emit(tx, {
        aggregateType: "Customer",
        aggregateId: customer.id,
        eventType: DomainEvents.CustomerCreated,
        payload: {
          customerId: customer.id,
          code: customer.code,
          name: customer.companyName ?? `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim(),
        } as CustomerEventPayload,
      });

      // Phase 3 Round 2D: optional initial OperationalNote (same transaction)
      const noteText = normalizeInitialNote(input.initialNote);
      let initialNote: any = null;
      if (noteText) {
        initialNote = await tx.operationalNote.create({
          data: {
            entityType: "Customer",
            entityId: customer.id,
            text: noteText,
            visibility: "INTERNAL",
            authorUserId: null,
            authorName: actor ?? null,
          },
        });
      }

      return { customer, eventId, initialNote };
    });

    await this.eventBus.publishPending();
    return result;
  }

  /**
   * D1A: Get customer IDs that belong to Platform CRM scope (all customers
   * except partner-storefront-only end-customers).
   */
  private async getMarketplaceCustomerIds(): Promise<string[]> {
    const [customers, marketplaceOrders, marketplaceRequests, storefrontOrders] = await Promise.all([
      this.prisma.customer.findMany({ select: { id: true } }),
      this.prisma.order.findMany({
        where: { acquisitionSource: 'MARKETPLACE' as any },
        select: { customerId: true },
      }),
      // A customer who submitted a Request is already a CRM lead,
      // even before Request → Order conversion.
      this.prisma.request.findMany({
        where: { customerId: { not: null } },
        select: { customerId: true },
      }),
      this.prisma.order.findMany({
        where: { acquisitionSource: 'PARTNER_STOREFRONT' as any },
        select: { customerId: true },
      }),
    ]);
    // Navitravel CRM has no storefront: every customer created by staff is a
    // CRM customer, including one without a request yet (e.g. a returning
    // client who writes in WhatsApp). Only customers known exclusively from
    // partner-storefront orders stay outside Platform CRM.
    const crmActivity = new Set([
      ...marketplaceOrders.map((o) => o.customerId),
      ...marketplaceRequests.map((r) => r.customerId),
    ].filter((c): c is string => c !== null));
    const storefrontOnly = new Set(
      storefrontOrders.map((o) => o.customerId).filter((c): c is string => c !== null && !crmActivity.has(c)),
    );
    return customers.map((c) => c.id).filter((id) => !storefrontOnly.has(id));
  }
  async listCustomers(query: CustomerListQuery) {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));

    // D8 (B-06): malformed query dates → canonical 400 BEFORE any DB read
    // (fail-fast boundary validation; period params validated independently).
    const dateFrom = parseDateParam(query.dateFrom, "dateFrom");
    const dateTo = parseDateParam(query.dateTo, "dateTo");

    // D1A: Platform CRM Marketplace scope isolation.
    // Exclude Storefront-only end-customers from Platform CRM Customers.
    // A customer is "Marketplace" if they have at least one Marketplace Order
    // OR at least one PartnerCustomerRelation with a Marketplace partner.
    const marketplaceCustomerIds = await this.getMarketplaceCustomerIds();
    if (marketplaceCustomerIds.length === 0) {
      return { items: [], total: 0, page, pageSize };
    }

    // SR-CRM-01: When period is specified, filter to customers with qualifying
    // activity — matching Analytics 'Active Customers' EXACT semantics:
    // Analytics counts DISTINCT customerIds from Orders WHERE
    //   acquisitionSource IN ('MARKETPLACE', 'PARTNER_STOREFRONT')
    //   AND createdAt ∈ [from, to)
    let activeCustomerIds: string[] | undefined;
    if (query.dateFrom || query.dateTo) {
      const orderWhere: any = {
        acquisitionSource: { in: ['MARKETPLACE', 'PARTNER_STOREFRONT'] as any },
      };
      if (query.dateFrom || query.dateTo) {
        // D8 (B-06): malformed query dates → canonical 400 BadRequestException.
        orderWhere.createdAt = {
          ...(dateFrom ? { gte: dateFrom } : {}),
          ...(dateTo ? { lt: dateTo } : {}),
        };
      }
      const activeOrders = await this.prisma.order.findMany({
        where: orderWhere,
        select: { customerId: true },
      });
      activeCustomerIds = [...new Set(activeOrders.map((o) => o.customerId).filter((c): c is string => c !== null))];
      // If no active customers in period, return empty result
      if (activeCustomerIds.length === 0) {
        return { items: [], total: 0, page, pageSize };
      }
    }

    const where: Prisma.CustomerWhereInput = {
      ...(query.status ? { status: query.status as EntityStatus } : {}),
      ...(query.customerType ? { type: query.customerType as CustomerType } : {}),
      // D1A: Scope to Marketplace customers only
      ...(activeCustomerIds
        ? { id: { in: marketplaceCustomerIds.filter((id) => activeCustomerIds!.includes(id)) } }
        : { id: { in: marketplaceCustomerIds } }),
      ...(query.search
        ? {
            OR: [
              { email: { contains: query.search, mode: "insensitive" } },
              { phone: { contains: query.search } },
              { firstName: { contains: query.search, mode: "insensitive" } },
              { lastName: { contains: query.search, mode: "insensitive" } },
              { companyName: { contains: query.search, mode: "insensitive" } },
              { code: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const orderBy = buildSortClause(
      query.sortBy,
      query.sortDirection,
      { code: 'code', name: 'companyName', type: 'type', email: 'email', phone: 'phone', status: 'status', createdAt: 'createdAt' },
      { createdAt: 'desc' },
    );

    const [items, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.customer.count({ where }),
    ]);

    return { items, total, page, pageSize };
  }

  async getCustomer(id: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      include: { contacts: { orderBy: { createdAt: "asc" } }, history: { orderBy: { createdAt: "desc" }, take: 50 } },
    });
    if (!customer) throw new NotFoundError(`Customer ${id} not found`);
    // D1A: Deny access to Storefront-only customers via Platform CRM
    const marketplaceIds = await this.getMarketplaceCustomerIds();
    if (!marketplaceIds.includes(id)) {
      throw new NotFoundError(`Customer ${id} not found`);
    }
    return customer;
  }

  /**
   * Latest traveler identity used by this customer. Used by the request form to
   * prefill "customer is a traveler" with FIO / birth date / passport data.
   */
  async getCustomerTravelProfile(id: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id }, select: { id: true } });
    if (!customer) throw new NotFoundError(`Customer ${id} not found`);
    const traveler = await this.prisma.orderTraveler.findFirst({
      where: { customerId: id },
      orderBy: { order: { createdAt: "desc" } },
      select: {
        firstName: true,
        lastName: true,
        birthDate: true,
        citizenship: true,
        passportSeries: true,
        passportNumber: true,
        passportExpiry: true,
      },
    });
    if (!traveler) return null;
    return {
      ...traveler,
      birthDate: traveler.birthDate ? traveler.birthDate.toISOString().slice(0, 10) : null,
      passportExpiry: traveler.passportExpiry ? traveler.passportExpiry.toISOString().slice(0, 10) : null,
    };
  }

  async updateCustomer(id: string, input: UpdateCustomerInput, actor?: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.customer.findUnique({ where: { id } });
      if (!existing) throw new NotFoundError(`Customer ${id} not found`);

      const customer = await tx.customer.update({
        where: { id },
        data: {
          firstName: input.firstName !== undefined ? input.firstName : existing.firstName,
          lastName: input.lastName !== undefined ? input.lastName : existing.lastName,
          companyName: input.companyName !== undefined ? input.companyName : existing.companyName,
          phone: input.phone !== undefined ? input.phone : existing.phone,
          ...(input.phone !== undefined ? { phoneCanonical: normalizePhoneE164(input.phone) } : {}),
          status: input.status ?? existing.status,
          version: { increment: 1 },
        },
        select: { id: true, code: true, type: true, firstName: true, lastName: true, companyName: true, email: true, status: true, version: true },
      });

      await tx.customerHistory.create({
        data: {
          customerId: id,
          action: "update",
          from: existing.status,
          to: customer.status,
          fields: { firstName: input.firstName, lastName: input.lastName, phone: input.phone } as Prisma.InputJsonValue,
          actorId: actor ?? null,
          actorName: actor ?? null,
          comment: "Клиент обновлён",
        },
      });

      const eventId = await this.eventBus.emit(tx, {
        aggregateType: "Customer",
        aggregateId: id,
        eventType: DomainEvents.CustomerUpdated,
        payload: {
          customerId: id,
          code: customer.code,
          name: customer.companyName ?? `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim(),
          changedFields: Object.keys(input),
        } as CustomerEventPayload,
      });

      return { customer, eventId };
    });

    await this.eventBus.publishPending();
    return result;
  }

  /**
   * Step 1.9 — CRM-owned application command для BUYER identity link.
   *
   * create-or-link crm.Customer по каноническому ключу:
   *  - email (нормализованный, Customer.email @unique) → reuse (link), НЕ merge;
   *  - M4.2 (ADR-0016): телефон (canonical E.164) — resolver-ключ: однозначное
   *    совпадение при новом email → reuse существующего Customer (link, не
   *    дубликат); >1 совпадений → ConflictError (AMBIGUOUS, никакого
   *    auto-merge/auto-pick); email-ключ с конфликтующим телефоном →
   *    ConflictError (детерминированный отказ вместо тихого выбора);
   *  - retry/повтор регистрации никогда не создаёт дубликат (unique + reuse);
   *  - ФИО/имя НЕ являются ключом связи (verification-only, M4.2: одинаковое
   *    ФИО при разных номерах не мержится — no auto-merge by construction);
   *  - работает в транзакции вызывающего (tx): вся orchestration регистрации
   *    (User + Customer + link) атомарна, иначе регистрация падает целиком.
   *
   * Владелец Customer — CRM: пишет crm.* только этот сервис, вызванный как
   * application service из Auth (security не трогает crm.Customer напрямую).
   */
  async ensureCustomerForBuyer(
    tx: Prisma.TransactionClient,
    input: EnsureBuyerCustomerInput,
  ): Promise<{ customerId: string; created: boolean }> {
    const email = normalizeEmail(input.email);
    const canonicalPhone = normalizePhoneE164(input.phone);
    // M4.6: лок ДО проверок — конкурентная регистрация с теми же ключами
    // сериализуется, второй транзактор видит закоммиченную строку.
    await this.lockCustomerIdentityKeys(tx, { email, canonicalPhone });

    // Deterministic reuse: ровно один Customer на email (unique constraint).
    const existing = await tx.customer.findUnique({ where: { email }, select: { id: true } });

    // M4.2 (ADR-0016): телефон — ключ резолва. Тот же общий lookup, что в
    // WhatsApp/CRM (0/1/>1 по каноническому E.164, включая legacy-строки).
    const phoneIds = canonicalPhone ? await findCustomerIdsByCanonicalPhone(tx, canonicalPhone) : [];

    if (existing) {
      // Email найден, но телефон указывает на другого/неоднозначного
      // владельца — детерминированный конфликт, никакого тихого выбора.
      if (phoneIds.length > 0 && !phoneIds.includes(existing.id)) {
        if (phoneIds.length === 1) {
          throw new ConflictError("Phone belongs to another customer");
        }
        throw new ConflictError("Phone matches multiple customers (AMBIGUOUS)");
      }
      return { customerId: existing.id, created: false };
    }

    // Resolve-before-create: телефон однозначно нашёл существующего
    // Customer → reuse (link), не дубликат. >1 → AMBIGUOUS → отказ
    // (не auto-merge, не auto-pick, не создание третьего дубля).
    if (phoneIds.length === 1) return { customerId: phoneIds[0], created: false };
    if (phoneIds.length > 1) {
      throw new ConflictError("Phone matches multiple customers (AMBIGUOUS)");
    }

    const code = await this.ids.nextCode(tx, "CUS");
    const customer = await tx
      .customer.create({
        data: {
          code,
          type: "PERSON",
          firstName: input.firstName ?? null,
          lastName: input.lastName ?? null,
          email,
          phone: input.phone ?? null,
          phoneCanonical: canonicalPhone,
          status: "ACTIVE",
          version: 1,
        },
        select: { id: true, code: true },
      })
      .catch((error) => this.rethrowIdentityRace(error));

    await tx.customerHistory.create({
      data: {
        customerId: customer.id,
        action: "created",
        to: "ACTIVE",
        actorId: input.actorUserId ?? null,
        actorName: input.actorUserId ?? null,
        comment: "Buyer self-registration (Step 1.9)",
      },
    });

    await this.eventBus.emit(tx, {
      aggregateType: "Customer",
      aggregateId: customer.id,
      eventType: DomainEvents.CustomerCreated,
      payload: {
        customerId: customer.id,
        code: customer.code,
        name: `${input.firstName ?? ""} ${input.lastName ?? ""}`.trim(),
      } as CustomerEventPayload,
    });

    return { customerId: customer.id, created: true };
  }

  /**
   * M4.1 (ADR-0016) — явная idempotent backfill-команда: phoneCanonical из phone.
   * CRM-owned (пишет crm.Customer). Правила:
   *  - нормализация — shared/phone (единственный E.164-канон);
   *  - невалидный/отсутствующий phone → phoneCanonical=null (не угадывать);
   *  - одинаковый canonical у нескольких Customer → ВСЕМ записываем значение,
   *    группа попадает в отчёт conflicts (реальные дубли dev-данных) — никакого
   *    auto-merge; resolution через resolver AMBIGUOUS + manual path;
   *  - dryRun=true → только чтения и отчёт.
   */
  async backfillPhoneCanonical(dryRun = false): Promise<{
    scanned: number;
    updated: number;
    invalid: number;
    conflicts: { canonicalPhone: string; customerIds: string[] }[];
    dryRun: boolean;
  }> {
    const customers = await this.prisma.customer.findMany({
      select: { id: true, code: true, phone: true, phoneCanonical: true },
    });
    let updated = 0;
    let invalid = 0;
    const canonMap = new Map<string, string[]>();
    for (const c of customers) {
      const canonical = normalizePhoneE164(c.phone);
      if (!canonical) {
        invalid += 1;
        if (!dryRun && c.phoneCanonical !== null) {
          await this.prisma.customer.update({ where: { id: c.id }, data: { phoneCanonical: null } });
          updated += 1;
        }
        continue;
      }
      const ids = canonMap.get(canonical) ?? [];
      ids.push(c.id);
      canonMap.set(canonical, ids);
      if (c.phoneCanonical !== canonical) {
        updated += 1;
        if (!dryRun) {
          await this.prisma.customer.update({ where: { id: c.id }, data: { phoneCanonical: canonical } });
        }
      }
    }
    const conflicts = [...canonMap.entries()]
      .filter(([, ids]) => ids.length > 1)
      .map(([canonicalPhone, customerIds]) => ({ canonicalPhone, customerIds }));
    return { scanned: customers.length, updated, invalid, conflicts, dryRun };
  }

  /**
   * Step 1.9 — sync email на связанном Customer (identity-поле владеет security;
   * Customer.email синхронизируется ОДНИМ CRM-owned command, чтобы канонический
   * ключ связи оставался детерминированным). Провал → 404/409, без частичных правок.
   */
  async updateCustomerEmail(customerId: string, email: string): Promise<void> {
    const normalized = normalizeEmail(email);
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.customer.findUnique({ where: { id: customerId }, select: { id: true } });
      if (!existing) throw new NotFoundError(`Customer ${customerId} not found`);
      const dup = await tx.customer.findUnique({ where: { email: normalized }, select: { id: true } });
      if (dup && dup.id !== customerId) throw new ConflictError("Email already used by another customer");
      await tx.customer.update({ where: { id: customerId }, data: { email: normalized, version: { increment: 1 } } });
      await tx.customerHistory.create({
        data: {
          customerId,
          action: "update",
          fields: { email: normalized } as Prisma.InputJsonValue,
          comment: "Email synced from User identity (Step 1.9)",
        },
      });
    });
  }

  /**
   * Step 1.10 — CRM-owned application command для Partner activation
   * (create-or-link crm.Partner). Вызывается ТОЛЬКО из approve-оркестрации
   * (PartnerOnboardingService) внутри её транзакции (tx): CRM остаётся
   * владельцем Partner, security НЕ пишет в crm.* напрямую (ADR-0004).
   *
   * Deterministic matching (ADR-0004 §9):
   *  - INDIVIDUAL → contactEmail (нормализованный, partial unique в БД);
   *  - COMPANY   → registrationNumber (partial unique в БД);
   *  - НЕ merge по brand/display name; ambiguous/no key → создать новый Partner
   *    (нет ключа = нет кандидата для ошибочного link);
   *  - retry approve идемпотентен: повторный create с тем же ключом физически
   *    невозможен (DB partial unique) + reuse существующего.
   */
  async createOrLinkPartner(
    tx: Prisma.TransactionClient,
    input: CreateOrLinkPartnerInput,
  ): Promise<{ partnerId: string; created: boolean }> {
    const contactEmail = input.contactEmail ? normalizeEmail(input.contactEmail) : undefined;
    // Deterministic reuse: ровно один Partner на ключ (DB partial unique).
    if (contactEmail) {
      const existing = await tx.partner.findUnique({ where: { contactEmail }, select: { id: true } });
      if (existing) return { partnerId: existing.id, created: false };
    }
    if (input.registrationNumber) {
      const existing = await tx.partner.findUnique({
        where: { registrationNumber: input.registrationNumber },
        select: { id: true },
      });
      if (existing) return { partnerId: existing.id, created: false };
    }

    const code = await this.ids.nextCode(tx, "PRN");
    const partner = await tx.partner.create({
      data: {
        code,
        name: input.name,
        companyId: input.companyId ?? null,
        contactEmail: contactEmail ?? null,
        registrationNumber: input.registrationNumber ?? null,
        taxId: input.taxId ?? null,
        countryCode: input.countryCode ?? null,
        status: "ACTIVE",
      },
      select: { id: true, code: true, name: true },
    });

    // STRICT REVIEW FIX (PII minimization): contactEmail/registrationNumber убраны
    // из payload — единственный consumer (Catalog seller profile) использует только
    // partnerId (countryCode читает из CRM по ID). Канонические identity-ключи
    // остаются в CRM master-data.
    await this.eventBus.emit(tx, {
      aggregateType: "Partner",
      aggregateId: partner.id,
      eventType: DomainEvents.PartnerCreated,
      payload: {
        partnerId: partner.id,
        code: partner.code,
        name: partner.name,
        source: "partner_onboarding",
      } as PartnerEventPayload,
    });

    // Авто-курсы нового поставщика (USD 1.7 / EUR 1.91 к AZN) — в той же
    // транзакции, что и Partner (атомарность создания + ставок).
    await this.seedDefaultFxRates(tx, partner.code);

    return { partnerId: partner.id, created: true };
  }

  // ── Contact / Company / Partner / Supplier ─────────────────────────────────

  async createContact(customerId: string, input: CreateContactInput) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } });
    if (!customer) throw new NotFoundError(`Customer ${customerId} not found`);
    return this.prisma.$transaction(async (tx) => {
      const code = await this.ids.nextCode(tx, "CNT");
      return tx.contact.create({
        data: { code, customerId, name: input.name, email: input.email ?? null, phone: input.phone ?? null, role: input.role ?? null },
      });
    });
  }

  async listContacts(customerId: string) {
    return this.prisma.contact.findMany({ where: { customerId }, orderBy: { createdAt: "asc" } });
  }

  async createCompany(name: string, inn?: string) {
    return this.prisma.$transaction(async (tx) => {
      const code = await this.ids.nextCode(tx, "COM");
      return tx.company.create({ data: { code, name, inn: inn ?? null, status: "ACTIVE" } });
    });
  }

  async listCompanies() {
    return this.prisma.company.findMany({ orderBy: { name: "asc" } });
  }

  /**
   * Создание поставщика/партнёра (PRN-*). Дефолтные курсы к AZN ставятся В
   * ТОЙ ЖЕ транзакции — создание поставщика и ставок атомарно.
   */
  async createPartner(name: string, companyId?: string, countryCode?: string, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const code = await this.ids.nextCode(tx, "PRN");
      const partner = await tx.partner.create({ data: { code, name, companyId: companyId ?? null, countryCode: countryCode ?? null, status: "ACTIVE" } });
      await this.seedDefaultFxRates(tx, partner.code, actor);
      return partner;
    });
  }

  /**
   * Смена статуса партнёра (активный ↔ неактивный). Статус читают поисковые
   * пикеры «Поставщики» (listSuppliersOfService) и резолвинг курсов — у
   * выключенного партнёра поставщика в форме больше нет.
   */
  async updatePartnerStatus(id: string, status: EntityStatus, actor?: string) {
    const existing = await this.prisma.partner.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundError(`Partner ${id} not found`);
    return this.prisma.partner.update({ where: { id }, data: { status } });
  }

  async createSupplier(name: string, companyId?: string, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const code = await this.ids.nextCode(tx, "SUP");
      const supplier = await tx.supplier.create({ data: { code, name, companyId: companyId ?? null, status: "ACTIVE" } });
      await this.seedDefaultFxRates(tx, supplier.code, actor);
      return supplier;
    });
  }

  /**
   * Авто-курсы ТОЛЬКО ЧТО созданного поставщика: 1 USD = 1.7 AZN,
   * 1 EUR = 1.91 AZN (DEFAULT_SUPPLIER_FX_RATES). Идемпотентно: строка уже
   * есть → пропускаем (история не шумит). Пишется напрямую через tx (без
   * SupplierFxRateService), чтобы не замкнуть цикл модулей
   * SecurityModule → CrmModule → FinanceModule → SecurityService. AuditLog не
   * пишется — установка системная, не действие админа; провенанс остаётся в
   * SupplierFxRateHistory (actor = создавший поставщика).
   */
  private async seedDefaultFxRates(
    tx: Prisma.TransactionClient,
    supplierCode: string,
    actor?: Actor,
  ): Promise<void> {
    // Управляющая валюта V1 зафиксирована (AZN) — как в SupplierFxRateService.
    const TARGET = "AZN";
    for (const [sourceCurrencyIso, rate] of DEFAULT_SUPPLIER_FX_RATES) {
      const existing = await tx.supplierFxRate.findUnique({
        where: {
          supplierCode_sourceCurrencyIso_targetCurrencyIso: {
            supplierCode,
            sourceCurrencyIso,
            targetCurrencyIso: TARGET,
          },
        },
      });
      if (existing) continue;
      const code = await this.ids.nextCode(tx, "SFX");
      const row = await tx.supplierFxRate.create({
        data: {
          code,
          supplierCode,
          sourceCurrencyIso,
          targetCurrencyIso: TARGET,
          rate,
          updatedById: actor?.id ?? null,
          updatedByName: actor?.username ?? null,
        },
      });
      await tx.supplierFxRateHistory.create({
        data: {
          rateId: row.id,
          action: "CREATE",
          oldRate: null,
          newRate: rate,
          actorId: actor?.id ?? null,
          actorName: actor?.username ?? null,
        },
      });
    }
  }

  async listSuppliers() {
    return this.prisma.supplier.findMany({ orderBy: { name: "asc" } });
  }

  // ── Step 3.5 Round 5 — Customer Commercial Partners from Transactional Activity ──

  /**
   * Derive commercial Partner relationships from canonical transactional activity.
   * Hard invariant: PartnerCustomerRelation is OPTIONAL enrichment, not required.
   * Commercial relationship exists when Order.customerId = customer AND Order.sellerPartnerId = partner.
   */
  async getCustomerPartners(customerId: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } });
    if (!customer) throw new NotFoundError(`Customer ${customerId} not found`);
    // D1A: Deny access to Storefront-only customers
    const marketplaceIds = await this.getMarketplaceCustomerIds();
    if (!marketplaceIds.includes(customerId)) {
      throw new NotFoundError(`Customer ${customerId} not found`);
    }

    // Get distinct partners from customer's Marketplace-scoped orders
    const partnerOrders = await this.prisma.order.findMany({
      where: { customerId, acquisitionSource: { not: 'PARTNER_STOREFRONT' as const } },
      select: { sellerPartnerId: true, id: true, amount: true, currency: true, createdAt: true, status: true },
    });

    // Group by partner and aggregate
    const partnerMap = new Map<string, { orderCount: number; totalAmount: number; currency: string; lastActivity: Date; orderIds: string[] }>();
    for (const o of partnerOrders) {
      if (!o.sellerPartnerId) continue;
      const existing = partnerMap.get(o.sellerPartnerId);
      if (existing) {
        existing.orderCount++;
        existing.totalAmount += Number(o.amount);
        if (o.createdAt > existing.lastActivity) existing.lastActivity = o.createdAt;
        existing.orderIds.push(o.id);
      } else {
        partnerMap.set(o.sellerPartnerId, {
          orderCount: 1,
          totalAmount: Number(o.amount),
          currency: o.currency,
          lastActivity: o.createdAt,
          orderIds: [o.id],
        });
      }
    }

    // Get bookings count per partner
    const allOrderIds = partnerOrders.map((o) => o.id);
    const partnerBookings = allOrderIds.length > 0
      ? await this.prisma.booking.findMany({
          where: { orderId: { in: allOrderIds } },
          select: { orderId: true },
        })
      : [];
    const bookingCountByOrder = new Map<string, number>();
    for (const b of partnerBookings) {
      bookingCountByOrder.set(b.orderId, (bookingCountByOrder.get(b.orderId) ?? 0) + 1);
    }

    // Fetch partner identities
    const partnerIds = Array.from(partnerMap.keys());
    const partners = partnerIds.length > 0
      ? await this.prisma.partner.findMany({
          where: { id: { in: partnerIds } },
          select: { id: true, code: true, name: true, status: true },
        })
      : [];
    const partnerIdentityMap = new Map(partners.map((p) => [p.id, p]));

    // Get optional PartnerCustomerRelation enrichment
    const relations = await this.prisma.partnerCustomerRelation.findMany({
      where: { customerId },
      select: { partnerId: true, lifecycle: true, leadSource: true, assignedTo: true },
    });
    const relationMap = new Map(relations.map((r) => [r.partnerId, r]));

    // Build result
    const result = partnerIds.map((pid) => {
      const agg = partnerMap.get(pid)!;
      let totalBookings = 0;
      for (const oid of agg.orderIds) {
        totalBookings += bookingCountByOrder.get(oid) ?? 0;
      }
      const identity = partnerIdentityMap.get(pid);
      const relation = relationMap.get(pid);
      return {
        partnerId: pid,
        partnerCode: identity?.code ?? null,
        partnerName: identity?.name ?? pid,
        partnerStatus: identity?.status ?? null,
        orderCount: agg.orderCount,
        totalBookings,
        totalAmount: agg.totalAmount,
        currency: agg.currency,
        lastActivity: agg.lastActivity.toISOString(),
        // Optional CRM enrichment
        lifecycle: relation?.lifecycle ?? null,
        leadSource: relation?.leadSource ?? null,
        assignedTo: relation?.assignedTo ?? null,
      };
    });

    // Sort by last activity descending
    result.sort((a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime());

    return { items: result, total: result.length };
  }

  // ── Partner List/Detail (Step 3.5 — CRM Completion) ────────────────────

  async listPartners(query: CustomerListQuery) {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));

    // Entitlement filter: partners with marketplace presence
    // Applied when: dateFrom/dateTo specified (period drill-down) OR entitled=true (Analytics drill-down)
    // Analytics counts:
    //   marketplacePartners = DISTINCT partnerId FROM Product WHERE
    //     status='PUBLISHED' AND channel='MARKETPLACE'
    //   storefrontPartners = DISTINCT partnerId FROM PartnerStorefront WHERE
    //     entitlementStatus='ACTIVE'
    // Total = union(marketplacePartners, storefrontPartners)
    let activePartnerIds: string[] | undefined;
    if (query.dateFrom || query.dateTo || query.entitled === 'true') {
      const marketplacePartnerIds = await this.prisma.$queryRaw<{ partnerId: string }[]>`
        SELECT DISTINCT p."partnerId"
        FROM catalog."Product" p
        INNER JOIN catalog."ProductPublicationChannel" ppc ON ppc."productId" = p.id
        WHERE p."status" = 'PUBLISHED' AND p."partnerId" IS NOT NULL AND ppc."channel" = 'MARKETPLACE'
      `;
      const storefrontPartnerIds = await this.prisma.$queryRaw<{ partnerId: string }[]>`
        SELECT DISTINCT "partnerId"
        FROM catalog."PartnerStorefront"
        WHERE "entitlementStatus" = 'ACTIVE' AND "partnerId" IS NOT NULL
      `;
      activePartnerIds = [...new Set([
        ...marketplacePartnerIds.map(p => p.partnerId),
        ...storefrontPartnerIds.map(p => p.partnerId),
      ])];
      if (activePartnerIds.length === 0) {
        return { items: [], total: 0, page, pageSize };
      }
    }

    const where: Prisma.PartnerWhereInput = {
      ...(query.status ? { status: query.status as EntityStatus } : {}),
      ...(activePartnerIds ? { id: { in: activePartnerIds } } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: "insensitive" } },
              { code: { contains: query.search, mode: "insensitive" } },
              { contactEmail: { contains: query.search, mode: "insensitive" } },
              { registrationNumber: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const orderBy = buildSortClause(
      query.sortBy,
      query.sortDirection,
      { code: 'code', name: 'name', email: 'contactEmail', country: 'countryCode', status: 'status', createdAt: 'createdAt' },
      { name: 'asc' },
    );

    const [items, total] = await Promise.all([
      this.prisma.partner.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.partner.count({ where }),
    ]);

    return { items, total, page, pageSize };
  }

  /**
   * Export all matching customers (no pagination).
   */
  async exportCustomers(query: { status?: string; customerType?: string; search?: string; dateFrom?: string; dateTo?: string }) {
    // D8 (B-06): malformed query dates → canonical 400 BEFORE any DB read
    // (fail-fast boundary validation; parity with listCustomers).
    const dateFrom = parseDateParam(query.dateFrom, "dateFrom");
    const dateTo = parseDateParam(query.dateTo, "dateTo");

    let activeCustomerIds: string[] | undefined;
    if (query.dateFrom || query.dateTo) {
      const orderWhere: any = {
        acquisitionSource: { in: ['MARKETPLACE', 'PARTNER_STOREFRONT'] as any },
      };
      if (query.dateFrom || query.dateTo) {
        // D8 (B-06): malformed query dates → canonical 400 BadRequestException.
        orderWhere.createdAt = {
          ...(dateFrom ? { gte: dateFrom } : {}),
          ...(dateTo ? { lt: dateTo } : {}),
        };
      }
      const activeOrders = await this.prisma.order.findMany({ where: orderWhere, select: { customerId: true } });
      activeCustomerIds = [...new Set(activeOrders.map((o) => o.customerId).filter(Boolean))] as string[];
      if (activeCustomerIds.length === 0) return { rows: [], total: 0 };
    }
    // D1A: Scope to Marketplace customers only
    const marketplaceCustomerIds = await this.getMarketplaceCustomerIds();
    if (marketplaceCustomerIds.length === 0) return { rows: [], total: 0 };
    const where: any = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.customerType ? { type: query.customerType } : {}),
      ...(activeCustomerIds
        ? { id: { in: marketplaceCustomerIds.filter((id) => activeCustomerIds!.includes(id)) } }
        : { id: { in: marketplaceCustomerIds } }),
      ...(query.search ? { OR: [
        { email: { contains: query.search, mode: 'insensitive' } },
        { firstName: { contains: query.search, mode: 'insensitive' } },
        { lastName: { contains: query.search, mode: 'insensitive' } },
        { companyName: { contains: query.search, mode: 'insensitive' } },
        { code: { contains: query.search, mode: 'insensitive' } },
      ] } : {}),
    };
    const items = await this.prisma.customer.findMany({ where, orderBy: { createdAt: 'desc' } });
    const rows = items.map(c => ({
      id: c.id, code: c.code, firstName: c.firstName ?? '', lastName: c.lastName ?? '',
      companyName: c.companyName ?? '', email: c.email ?? '', phone: c.phone ?? '',
      status: c.status, type: c.type ?? '', createdAt: c.createdAt?.toISOString() ?? '',
    }));
    return { rows, total: rows.length };
  }

  /**
   * Export all matching partners (no pagination).
   */
  async exportPartners(query: { status?: string; search?: string; entitled?: string; dateFrom?: string; dateTo?: string }) {
    let activePartnerIds: string[] | undefined;
    if (query.dateFrom || query.dateTo || query.entitled === 'true') {
      const marketplacePartnerIds = await this.prisma.$queryRaw<{ partnerId: string }[]>`
        SELECT DISTINCT p."partnerId" FROM catalog."Product" p
        INNER JOIN catalog."ProductPublicationChannel" ppc ON ppc."productId" = p.id
        WHERE p."status" = 'PUBLISHED' AND p."partnerId" IS NOT NULL AND ppc."channel" = 'MARKETPLACE'
      `;
      const storefrontPartnerIds = await this.prisma.$queryRaw<{ partnerId: string }[]>`
        SELECT DISTINCT "partnerId" FROM catalog."PartnerStorefront"
        WHERE "entitlementStatus" = 'ACTIVE' AND "partnerId" IS NOT NULL
      `;
      activePartnerIds = [...new Set([...marketplacePartnerIds.map(p => p.partnerId), ...storefrontPartnerIds.map(p => p.partnerId)])];
      if (activePartnerIds.length === 0) return { rows: [], total: 0 };
    }
    const where: any = {
      ...(query.status ? { status: query.status } : {}),
      ...(activePartnerIds ? { id: { in: activePartnerIds } } : {}),
      ...(query.search ? { OR: [
        { name: { contains: query.search, mode: 'insensitive' } },
        { code: { contains: query.search, mode: 'insensitive' } },
        { contactEmail: { contains: query.search, mode: 'insensitive' } },
        { registrationNumber: { contains: query.search, mode: 'insensitive' } },
      ] } : {}),
    };
    const items = await this.prisma.partner.findMany({ where, orderBy: { name: 'asc' }, select: { id: true, code: true, name: true, contactEmail: true, countryCode: true, registrationNumber: true, status: true } });
    const rows = items.map(p => ({
      id: p.id, code: p.code, name: p.name, contactEmail: p.contactEmail ?? '',
      countryCode: p.countryCode ?? '', registrationNumber: p.registrationNumber ?? '',
      status: p.status, createdAt: '',
    }));
    return { rows, total: rows.length };
  }

  async getPartner(id: string, sort?: { sortBy?: string; sortDirection?: string; status?: string; bookingStatus?: string; productStatus?: string; dateFrom?: string; dateTo?: string }) {
    const partner = await this.prisma.partner.findUnique({
      where: { id },
      include: {
        customerRelations: {
          include: { customer: true },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    if (!partner) throw new NotFoundError(`Partner ${id} not found`);

    // Aggregate: products (services) owned by this partner
    const productWhere: any = { partnerId: id };
    if (sort?.productStatus) productWhere.status = sort.productStatus;
    const products = await this.prisma.product.findMany({
      where: productWhere,
      orderBy: buildSortClause(
        sort?.sortBy,
        sort?.sortDirection,
        { code: 'code', name: 'title', type: 'type', status: 'status', createdAt: 'createdAt' },
        { createdAt: 'desc' },
      ),
      take: 20,
      select: { id: true, code: true, title: true, type: true, status: true, slug: true, createdAt: true },
    });
    const totalProducts = await this.prisma.product.count({ where: productWhere });

    // Aggregate: orders where this partner is seller — Marketplace scope only (Platform Workspace)
    const orderWhere: any = { sellerPartnerId: id, acquisitionSource: 'MARKETPLACE' as any };
    if (sort?.status) orderWhere.status = sort.status;
    if (sort?.dateFrom || sort?.dateTo) {
      orderWhere.createdAt = {
        ...(sort.dateFrom ? { gte: new Date(sort.dateFrom) } : {}),
        ...(sort.dateTo ? { lt: new Date(sort.dateTo) } : {}),
      };
    }
    const orders = await this.prisma.order.findMany({
      where: orderWhere,
      orderBy: buildSortClause(
        sort?.sortBy,
        sort?.sortDirection,
        { code: 'code', createdAt: 'createdAt', amount: 'amount', status: 'status' },
        { createdAt: 'desc' },
      ),
      take: 20,
      select: { id: true, code: true, referenceNumber: true, number: true, status: true, paymentStatus: true, amount: true, currency: true, customerId: true, createdAt: true },
    });
    const totalOrders = await this.prisma.order.count({ where: orderWhere });

    // Aggregate: bookings through partner's products — Marketplace scope only (Platform Workspace)
    // Analytics attributes bookings via product.partnerId, not orderId → sellerPartnerId
    const partnerProductIds = (
      await this.prisma.product.findMany({
        where: { partnerId: id },
        select: { id: true },
      })
    ).map((p) => p.id);

    const bookingWhere: any = partnerProductIds.length > 0
      ? { productId: { in: partnerProductIds }, acquisitionSource: 'MARKETPLACE' as any }
      : { productId: '__none__' };
    if (sort?.bookingStatus) bookingWhere.status = sort.bookingStatus;
    // Apply date filter to bookings (matching Analytics semantics: booking.createdAt in period)
    if (sort?.dateFrom || sort?.dateTo) {
      bookingWhere.createdAt = {
        ...(sort.dateFrom ? { gte: new Date(sort.dateFrom) } : {}),
        ...(sort.dateTo ? { lt: new Date(sort.dateTo) } : {}),
      };
    }
    const bookings = partnerProductIds.length > 0
      ? await this.prisma.booking.findMany({
          where: bookingWhere,
          orderBy: buildSortClause(
            sort?.sortBy,
            sort?.sortDirection,
            { code: 'code', createdAt: 'createdAt', amount: 'amount', status: 'status' },
            { createdAt: 'desc' },
          ),
          take: 20,
          select: { id: true, code: true, referenceNumber: true, status: true, amount: true, currency: true, orderId: true, createdAt: true },
        })
      : [];
    const totalBookings = partnerProductIds.length > 0
      ? await this.prisma.booking.count({ where: bookingWhere })
      : 0;    // PartnerStorefront state
    const storefront = await (this.prisma as any).partnerStorefront.findUnique({
      where: { partnerId: id },
      select: { id: true, code: true, slug: true, status: true, entitlementStatus: true, businessName: true, tagline: true, defaultLocale: true, countryCode: true, cityCode: true },
    });

    // Commercial customers from transactional activity (distinct by customerId)
    const distinctCustomerIds = [...new Set(orders.map((o) => o.customerId).filter((c): c is string => c !== null))];
    const commercialCustomers = distinctCustomerIds.length > 0
      ? await this.prisma.customer.findMany({
          where: { id: { in: distinctCustomerIds } },
          select: { id: true, code: true, firstName: true, lastName: true, companyName: true, email: true, status: true },
        })
      : [];
    const customerIdentityMap = new Map(commercialCustomers.map((c) => [c.id, c]));

    // Aggregate per customer: orders, bookings, amount, last activity
    const customerAggMap = new Map<string, { orderCount: number; totalAmount: number; currency: string; lastActivity: Date; bookingCount: number }>();
    for (const o of orders) {
      if (!o.customerId) continue;
      const existing = customerAggMap.get(o.customerId);
      const bookingCountForOrder = bookings.filter((b) => b.orderId === o.id).length;
      if (existing) {
        existing.orderCount++;
        existing.totalAmount += Number(o.amount);
        existing.bookingCount += bookingCountForOrder;
        if (o.createdAt > existing.lastActivity) existing.lastActivity = o.createdAt;
      } else {
        customerAggMap.set(o.customerId, {
          orderCount: 1,
          totalAmount: Number(o.amount),
          currency: o.currency,
          lastActivity: o.createdAt,
          bookingCount: bookingCountForOrder,
        });
      }
    }

    // Get optional PartnerCustomerRelation enrichment
    const relations = await this.prisma.partnerCustomerRelation.findMany({
      where: { partnerId: id },
      select: { customerId: true, lifecycle: true, leadSource: true, assignedTo: true },
    });
    const relationMap = new Map(relations.map((r) => [r.customerId, r]));

    // Build enriched commercial customer list
    const enrichedCustomers = distinctCustomerIds.map((cid) => {
      const identity = customerIdentityMap.get(cid);
      const agg = customerAggMap.get(cid)!;
      const relation = relationMap.get(cid);
      return {
        customerId: cid,
        customerCode: identity?.code ?? null,
        firstName: identity?.firstName ?? null,
        lastName: identity?.lastName ?? null,
        companyName: identity?.companyName ?? null,
        email: identity?.email ?? null,
        customerStatus: identity?.status ?? null,
        orderCount: agg.orderCount,
        bookingCount: agg.bookingCount,
        totalAmount: agg.totalAmount,
        currency: agg.currency,
        lastActivity: agg.lastActivity.toISOString(),
        // Optional CRM enrichment
        lifecycle: relation?.lifecycle ?? null,
        leadSource: relation?.leadSource ?? null,
        assignedTo: relation?.assignedTo ?? null,
      };
    });
    enrichedCustomers.sort((a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime());

    return {
      ...partner,
      products,
      totalProducts,
      orders,
      totalOrders,
      bookings,
      totalBookings,
      totalCustomers: enrichedCustomers.length,
      commercialCustomers: enrichedCustomers,
      storefront,
    };
  }

  // ── Customer Detail with related data (Step 3.5) ──────────────────────

  async getCustomerDetail(id: string, sort?: { sortBy?: string; sortDirection?: string; status?: string; bookingStatus?: string; paymentStatus?: string }) {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      include: {
        contacts: { orderBy: { createdAt: "asc" } },
        history: { orderBy: { createdAt: "desc" }, take: 50 },
        partnerRelations: {
          include: { partner: true },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    if (!customer) throw new NotFoundError(`Customer ${id} not found`);
    // D1A: Deny access to Storefront-only customers via Platform CRM
    const marketplaceIds = await this.getMarketplaceCustomerIds();
    if (!marketplaceIds.includes(id)) {
      throw new NotFoundError(`Customer ${id} not found`);
    }

    // ── Platform Marketplace business scope (Round 2) ──────────────────
    // Exclude Storefront end-customer commerce from Platform Customer 360.
    // A mixed Customer (MKT + SF activity) is visible thanks to Marketplace
    // relationship, but only Marketplace-scoped customer commerce is shown.
    const MARKETPLACE_SCOPE = { acquisitionSource: { not: 'PARTNER_STOREFRONT' as const } };

    // Aggregate orders from direct customerId reference — Marketplace scope only
    const orderWhere: any = { customerId: id, ...MARKETPLACE_SCOPE };
    if (sort?.status) orderWhere.status = sort.status;
    const orders = await this.prisma.order.findMany({
      where: orderWhere,
      orderBy: buildSortClause(
        sort?.sortBy,
        sort?.sortDirection,
        { code: 'code', name: 'number', createdAt: 'createdAt', amount: 'amount', status: 'status' },
        { createdAt: 'desc' },
      ),
      take: 20,
      select: { id: true, code: true, referenceNumber: true, number: true, status: true, paymentStatus: true, amount: true, paidAmount: true, currency: true, createdAt: true },
    });

    // ── Canonical Payment Ownership (Round 2C.2R) ─────────────────────────
    // Payment customer is resolved via:
    //   1. Direct: Payment.customerId == customer.id
    //   2. Order-derived: Payment.orderId → Order.customerId == customer.id
    // Merge + dedupe by Payment.id, then paginate/sort.

    // orderIds from the paginated orders (for UI bookings tab)
    const orderIds = orders.map((o) => o.id);

    // Get ALL Marketplace-scoped order IDs for this customer (no limit) for payment resolution
    const allOrderIds = (await this.prisma.order.findMany({
      where: { customerId: id, ...MARKETPLACE_SCOPE },
      select: { id: true },
    })).map((o) => o.id);

    // Bookings still use the paginated order set (UI tab)
    const bookingWhere: any = orderIds.length > 0 ? { orderId: { in: orderIds } } : { orderId: '__none__' };
    if (sort?.bookingStatus) bookingWhere.status = sort.bookingStatus;
    const [bookings, totalOrders, totalBookings] = await Promise.all([
      orderIds.length > 0
        ? this.prisma.booking.findMany({
            where: bookingWhere,
            orderBy: buildSortClause(
              sort?.sortBy,
              sort?.sortDirection,
              { code: 'code', createdAt: 'createdAt', amount: 'amount', status: 'status' },
              { createdAt: 'desc' },
            ),
            take: 20,
            select: { id: true, code: true, referenceNumber: true, status: true, amount: true, currency: true, orderId: true, productId: true, createdAt: true },
          })
        : Promise.resolve([]),
      this.prisma.order.count({ where: orderWhere }),
      orderIds.length > 0
        ? this.prisma.booking.count({ where: bookingWhere })
        : Promise.resolve(0),
    ]);
    // Note: orderIds = first 20 orders (for UI bookings tab)
    // allOrderIds = ALL order IDs (for canonical payment resolution)

    // Canonical payments: direct + order-derived, deduped
    const paymentSelect = { id: true, code: true, referenceNumber: true, status: true, amount: true, currency: true, orderId: true, paymentMethod: true, createdAt: true, paidAt: true } as const;
    // Scope direct payments: exclude those linked to Storefront orders
    // (a direct Payment.customerId match but orderId → PARTNER_STOREFRONT is excluded)
    const directPaymentWhere: any = { customerId: id };
    if (sort?.paymentStatus) directPaymentWhere.status = sort.paymentStatus;
    const orderPaymentWhere: any = allOrderIds.length > 0 ? { orderId: { in: allOrderIds } } : { orderId: '__none__' };
    if (sort?.paymentStatus) orderPaymentWhere.status = sort.paymentStatus;
    const [directPayments, orderPayments] = await Promise.all([
      this.prisma.payment.findMany({
        where: directPaymentWhere,
        select: paymentSelect,
      }),
      allOrderIds.length > 0
        ? this.prisma.payment.findMany({
            where: orderPaymentWhere,
            select: paymentSelect,
          })
        : Promise.resolve([]),
    ]);

    // Merge + dedupe: direct payments take precedence (same row if dual-link)
    const paymentMapById = new Map<string, typeof directPayments[number]>();
    for (const p of orderPayments) paymentMapById.set(p.id, p);
    for (const p of directPayments) paymentMapById.set(p.id, p); // direct overwrites if dual-link
    // Platform Marketplace scope: exclude payments linked to Storefront orders
    const scopedOrderIds = new Set(allOrderIds);
    let canonicalPayments = Array.from(paymentMapById.values()).filter((p) => {
      // Keep payments with no orderId (direct payments without order link)
      if (!p.orderId) return true;
      // Keep payments linked to Marketplace-scoped orders
      return scopedOrderIds.has(p.orderId);
    });

    // Deterministic sort on merged set
    const paymentSortKey = sort?.sortBy === 'paymentDate' ? 'paidAt'
      : sort?.sortBy === 'code' ? 'code'
      : sort?.sortBy === 'amount' ? 'amount'
      : sort?.sortBy === 'status' ? 'status'
      : 'createdAt';
    const paymentSortDir: 'asc' | 'desc' = sort?.sortDirection === 'asc' ? 'asc' : 'desc';
    canonicalPayments.sort((a, b) => {
      const aVal = a[paymentSortKey] ?? a.createdAt;
      const bVal = b[paymentSortKey] ?? b.createdAt;
      if (aVal === null && bVal === null) return 0;
      if (aVal === null) return 1;
      if (bVal === null) return -1;
      const cmp = aVal < bVal ? -1 : aVal > bVal ? 1 : 0;
      return paymentSortDir === 'desc' ? -cmp : cmp;
    });

    const totalPayments = canonicalPayments.length;
    canonicalPayments = canonicalPayments.slice(0, 20);

    // Enrich payments with Order context (code, number, item count)
    // orderMap includes both paginated orders (full objects) and on-demand fetched ones
    const orderMap = new Map<string, { referenceNumber: string; number: string }>();
    for (const o of orders) orderMap.set(o.id, { referenceNumber: o.referenceNumber, number: o.number });
    // For orders not in the paginated set, fetch their referenceNumber/number on demand
    const missingOrderIds = canonicalPayments
      .map(p => p.orderId)
      .filter((oid): oid is string => !!oid && !orderMap.has(oid));
    if (missingOrderIds.length > 0) {
      const missingOrders = await this.prisma.order.findMany({
        where: { id: { in: missingOrderIds } },
        select: { id: true, code: true, referenceNumber: true, number: true },
      });
      for (const o of missingOrders) orderMap.set(o.id, { referenceNumber: o.referenceNumber, number: o.number });
    }
    const enrichedPayments = canonicalPayments.map((p) => ({
      ...p,
      orderCode: orderMap.get(p.orderId!)?.referenceNumber ?? null,
      orderNumber: orderMap.get(p.orderId!)?.number ?? null,
    }));

    // Refunds: Customer → Order → Payment → Refund (cross-schema, no FK)
    const paymentIds = canonicalPayments.map((p) => p.id);
    const [refunds, totalRefunds] = paymentIds.length > 0
      ? await Promise.all([
          this.prisma.refund.findMany({
            where: { paymentId: { in: paymentIds } },
            orderBy: buildSortClause(
              sort?.sortBy,
              sort?.sortDirection,
              { code: 'code', refundDate: 'processedAt', amount: 'amount', status: 'status' },
              { createdAt: 'desc' },
            ),
            take: 20,
            select: { id: true, code: true, referenceNumber: true, amount: true, currency: true, status: true, reason: true, paymentId: true, orderId: true, createdAt: true, processedAt: true },
          }),
          this.prisma.refund.count({ where: { paymentId: { in: paymentIds } } }),
        ])
      : [[], 0];

    // Enrich refunds with Payment and Order context
    const paymentLookup = new Map(canonicalPayments.map((p) => [p.id, p]));
    const enrichedRefunds = refunds.map((r) => ({
      ...r,
      paymentCode: paymentLookup.get(r.paymentId)?.code ?? null,
      orderCode: orderMap.get(r.orderId)?.referenceNumber ?? null,
      orderNumber: orderMap.get(r.orderId)?.number ?? null,
    }));

    // Supplier side of the same client order. A supplier payout is linked
    // through allocations → obligations; legacy payouts may only carry the
    // canonical orderId on the payout row.
    const supplierObligations = allOrderIds.length
      ? await this.prisma.supplierObligation.findMany({
          where: { orderId: { in: allOrderIds } },
          select: { id: true, aznAmount: true, paidAmount: true, remainingAmount: true },
        })
      : [];
    const supplierPayouts = allOrderIds.length
      ? await this.prisma.supplierPayout.findMany({
          where: {
            OR: [
              { orderId: { in: allOrderIds } },
              { allocations: { some: { obligation: { orderId: { in: allOrderIds } } } } },
            ],
          },
          orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
          take: 20,
          include: {
            allocations: {
              include: {
                obligation: { select: { code: true, orderId: true, orderCode: true, bookingId: true, bookingCode: true } },
              },
            },
          },
        })
      : [];
    const supplierPaidAzn = supplierObligations.reduce(
      (sum, obligation) => sum.plus(obligation.paidAmount ?? new Prisma.Decimal(0)),
      new Prisma.Decimal(0),
    );
    const supplierRemainingAzn = supplierObligations.reduce(
      (sum, obligation) => sum.plus(obligation.remainingAmount ?? new Prisma.Decimal(0)),
      new Prisma.Decimal(0),
    );

    const requests = await this.prisma.request.findMany({
      where: { customerId: id },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true, code: true, referenceNumber: true, status: true,
        displayedPrice: true, displayedCurrency: true,
        confirmedPrice: true, confirmedCurrency: true,
        supplierPriceProposal: true, productId: true, productSnapshot: true,
        createdAt: true, updatedAt: true,
      },
    });
    const requestProductIds = [...new Set(requests.map((r) => r.productId).filter((v): v is string => Boolean(v)))];
    const requestProducts = requestProductIds.length
      ? await this.prisma.product.findMany({ where: { id: { in: requestProductIds } }, select: { id: true, title: true } })
      : [];
    const requestProductTitles = new Map(requestProducts.map((p) => [p.id, p.title]));
    const requestRows = requests.map((r) => {
      const snapshot = (r.productSnapshot ?? {}) as Record<string, unknown>;
      const oldPrice = r.displayedPrice?.toString() ?? null;
      const newPrice = r.confirmedPrice?.toString() ?? r.supplierPriceProposal?.toString() ?? oldPrice;
      const priceChanged = Boolean(
        (r.supplierPriceProposal != null) ||
        (r.confirmedPrice != null && r.displayedPrice != null && r.confirmedPrice.toString() !== r.displayedPrice.toString()),
      );
      return {
        id: r.id,
        code: r.code,
        referenceNumber: r.referenceNumber,
        status: r.status,
        serviceTitle: String(snapshot.productTitle ?? (r.productId ? requestProductTitles.get(r.productId) : "") ?? "—").replace(/\s+/g, " ").trim(),
        oldPrice,
        newPrice,
        currency: r.confirmedCurrency ?? r.displayedCurrency ?? "AZN",
        priceChanged,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });

    return {
      ...customer,
      requests: requestRows,
      orders,
      bookings,
      payments: enrichedPayments,
      supplierPayments: supplierPayouts.map((payout) => ({
        id: payout.id,
        code: payout.code,
        status: payout.status,
        supplierCode: payout.supplierCode,
        amount: payout.amount.toString(),
        currency: payout.currency,
        aznAmount: payout.aznAmount.toString(),
        orderId: payout.orderId ?? payout.allocations[0]?.obligation.orderId ?? null,
        orderCode: payout.orderCode ?? payout.allocations[0]?.obligation.orderCode ?? null,
        bookingId: payout.bookingId ?? payout.allocations[0]?.obligation.bookingId ?? null,
        bookingCode: payout.bookingCode ?? payout.allocations[0]?.obligation.bookingCode ?? null,
        occurredAt: payout.occurredAt.toISOString(),
        confirmedAt: payout.confirmedAt ? payout.confirmedAt.toISOString() : null,
        allocations: payout.allocations.map((allocation) => ({
          id: allocation.id,
          obligationCode: allocation.obligation.code,
          obligationOrderCode: allocation.obligation.orderCode,
          bookingCode: allocation.obligation.bookingCode,
          amount: allocation.amount.toString(),
          aznAmount: allocation.aznAmount.toString(),
          reversedAt: allocation.reversedAt ? allocation.reversedAt.toISOString() : null,
        })),
      })),
      supplierSummary: {
        total: supplierPayouts.length,
        paidAzn: supplierPaidAzn.toString(),
        remainingAzn: supplierRemainingAzn.toString(),
      },
      refunds: enrichedRefunds,
      summary: {
        totalRequests: requestRows.length,
        totalOrders,
        totalBookings,
        totalPayments,
        totalRefunds,
      },
    };
  }

  // ── Partner Customer Relations (Step 3.5B) ──────────────────────────────

  async createPartnerCustomerRelation(partnerId: string, customerId: string, input: { leadSource?: string; assignedTo?: string; lifecycle?: string; tags?: string[]; notes?: string }, actor?: string) {
    const partner = await this.prisma.partner.findUnique({ where: { id: partnerId }, select: { id: true } });
    if (!partner) throw new NotFoundError(`Partner ${partnerId} not found`);
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } });
    if (!customer) throw new NotFoundError(`Customer ${customerId} not found`);

    const existing = await this.prisma.partnerCustomerRelation.findUnique({ where: { partnerId_customerId: { partnerId, customerId } } });
    if (existing) throw new ConflictError(`Relation between partner ${partnerId} and customer ${customerId} already exists`);

    const result = await this.prisma.$transaction(async (tx) => {
      const relation = await tx.partnerCustomerRelation.create({
        data: {
          partnerId,
          customerId,
          leadSource: input.leadSource ?? null,
          assignedTo: input.assignedTo ?? null,
          lifecycle: input.lifecycle ?? "LEAD",
          tags: input.tags ?? [],
          notes: input.notes ?? null,
        },
      });

      await tx.partnerCustomerRelationHistory.create({
        data: {
          relationId: relation.id,
          action: "created",
          to: "ACTIVE",
          actorId: actor ?? null,
          actorName: actor ?? null,
          comment: "Partner-Customer relation created",
        },
      });

      return relation;
    });

    return result;
  }

  async updatePartnerCustomerRelation(relationId: string, input: { status?: EntityStatus; lifecycle?: string; tags?: string[]; notes?: string; assignedTo?: string }, actor?: string) {
    const existing = await this.prisma.partnerCustomerRelation.findUnique({ where: { id: relationId } });
    if (!existing) throw new NotFoundError(`Partner-Customer relation ${relationId} not found`);

    const result = await this.prisma.$transaction(async (tx) => {
      const relation = await tx.partnerCustomerRelation.update({
        where: { id: relationId },
        data: {
          status: input.status ?? existing.status,
          lifecycle: input.lifecycle ?? existing.lifecycle,
          tags: input.tags ?? existing.tags,
          notes: input.notes ?? existing.notes,
          assignedTo: input.assignedTo ?? existing.assignedTo,
          version: { increment: 1 },
        },
      });

      await tx.partnerCustomerRelationHistory.create({
        data: {
          relationId,
          action: "update",
          from: existing.status,
          to: relation.status,
          fields: input as Prisma.InputJsonValue,
          actorId: actor ?? null,
          actorName: actor ?? null,
          comment: "Partner-Customer relation updated",
        },
      });

      return relation;
    });

    return result;
  }

  // ── Step 3.5C — Three-Context CRM ─────────────────────────────────────

  /**
   * CRM tier for a partner: BASIC (Marketplace) or PRO (Storefront Pro).
   * Determined by: partner has an ACTIVE PartnerStorefront with entitlementStatus = ACTIVE.
   */
  async getCrmTier(partnerId: string): Promise<"BASIC" | "PRO"> {
    const storefront = await (this.prisma as any).partnerStorefront.findUnique({
      where: { partnerId },
      select: { status: true, entitlementStatus: true },
    });
    if (storefront?.status === "ACTIVE" && storefront?.entitlementStatus === "ACTIVE") {
      return "PRO";
    }
    return "BASIC";
  }

  /**
   * Extract partnerId from authenticated actor context.
   */
  private assertPartnerActor(actor?: { partnerId?: string | null }): string {
    if (!actor?.partnerId) {
      throw new ForbiddenException("Partner account required for partner CRM operations");
    }
    return actor.partnerId;
  }

  /**
   * Step 3.5C — Three-context customer list.
   * - BASIC: customers from marketplace orders (sellerPartnerId = partnerId)
   * - PRO: customers from PartnerCustomerRelation + marketplace orders
   * Server-scoped: actor.partnerId is the ONLY source of partner scope.
   */
  async listPartnerCustomers(
    partnerActor: { partnerId?: string | null },
    query: CustomerListQuery,
  ) {
    const partnerId = this.assertPartnerActor(partnerActor);
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));
    const tier = await this.getCrmTier(partnerId);

    if (tier === "BASIC") {
      // Marketplace Basic: customers from own marketplace orders
      const orderWhere: any = { sellerPartnerId: partnerId };
      if (query.search) {
        const s = query.search.toLowerCase();
        orderWhere.customer = {
          OR: [
            { email: { contains: s, mode: "insensitive" } },
            { firstName: { contains: s, mode: "insensitive" } },
            { lastName: { contains: s, mode: "insensitive" } },
            { companyName: { contains: s, mode: "insensitive" } },
            { code: { contains: s, mode: "insensitive" } },
          ],
        };
      }

      // Get distinct customer IDs from partner's orders
      const orderCustomers = await this.prisma.order.findMany({
        where: orderWhere,
        select: { customerId: true },
        distinct: ["customerId"],
      });
      const customerIds = orderCustomers
        .map((o) => o.customerId)
        .filter((id): id is string => id !== null);

      if (customerIds.length === 0) {
        return { items: [], total: 0, page, pageSize, tier };
      }

      const customerWhere: any = { id: { in: customerIds } };
      if (query.status) customerWhere.status = query.status;

      // Step 3.7A: Marketplace Basic contact policy — omit direct-contact fields
      const customerSelect = {
        id: true, code: true, type: true, firstName: true, lastName: true,
        companyName: true, status: true, createdAt: true,
        // email and phone intentionally omitted for Marketplace Basic
      } as const;

      const [customers, total] = await Promise.all([
        this.prisma.customer.findMany({
          where: customerWhere,
          select: customerSelect,
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.prisma.customer.count({ where: customerWhere }),
      ]);

      return { items: customers, total, page, pageSize, tier };
    }

    // Storefront Pro: customers from PartnerCustomerRelation
    const relationWhere: Prisma.PartnerCustomerRelationWhereInput = {
      partnerId,
      ...(query.status ? { status: query.status as EntityStatus } : {}),
    };

    const [relations, totalRelations] = await Promise.all([
      this.prisma.partnerCustomerRelation.findMany({
        where: relationWhere,
        include: {
          customer: {
            select: {
              id: true, code: true, type: true, firstName: true, lastName: true,
              companyName: true, email: true, phone: true, status: true, createdAt: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.partnerCustomerRelation.count({ where: relationWhere }),
    ]);

    let items = relations.map((r) => ({
      ...r.customer,
      _relation: { id: r.id, lifecycle: r.lifecycle, leadSource: r.leadSource, tags: r.tags, notes: r.notes, assignedTo: r.assignedTo },
    }));

    if (query.search) {
      const s = query.search.toLowerCase();
      items = items.filter((item) =>
        item.email.toLowerCase().includes(s) ||
        (item.firstName ?? '').toLowerCase().includes(s) ||
        (item.lastName ?? '').toLowerCase().includes(s) ||
        (item.companyName ?? '').toLowerCase().includes(s) ||
        item.code.toLowerCase().includes(s),
      );
    }

    return { items, total: totalRelations, page, pageSize, tier };
  }

  /**
   * Step 3.5C — Three-context customer detail.
   * - BASIC: customer identity + own marketplace orders/bookings/payments
   * - PRO: full Customer 360 with relation fields
   * Server-scoped: actor.partnerId is the ONLY source of partner scope.
   */
  async getPartnerCustomerDetail(
    customerId: string,
    partnerActor: { partnerId?: string | null },
  ) {
    const partnerId = this.assertPartnerActor(partnerActor);
    const tier = await this.getCrmTier(partnerId);

    // Verify access: Basic checks orders, Pro checks relation
    if (tier === "BASIC") {
      const orderCount = await this.prisma.order.count({
        where: { customerId, sellerPartnerId: partnerId },
      });
      if (orderCount === 0) throw new NotFoundError(`Customer ${customerId} not found in partner marketplace`);
    } else {
      const relation = await this.prisma.partnerCustomerRelation.findUnique({
        where: { partnerId_customerId: { partnerId, customerId } },
      });
      if (!relation) throw new NotFoundError(`Customer ${customerId} not found in partner CRM`);
    }

    // Get customer (basic identity)
    // Step 3.7A: Marketplace Basic contact policy — omit direct-contact fields
    const customerSelect: any = {
      id: true, code: true, type: true, firstName: true, lastName: true,
      companyName: true, status: true, createdAt: true,
    };
    if (tier === "PRO") {
      customerSelect.email = true;
      customerSelect.phone = true;
    }
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: customerSelect,
    });
    if (!customer) throw new NotFoundError(`Customer ${customerId} not found`);

    // Partner-scoped orders: only orders where sellerPartnerId = actor.partnerId
    const orders = await this.prisma.order.findMany({
      where: { customerId, sellerPartnerId: partnerId },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true, code: true, number: true, status: true, paymentStatus: true,
        amount: true, paidAmount: true, currency: true, createdAt: true,
      },
    });

    const orderIds = orders.map((o) => o.id);

    const [bookings, payments, totalOrders, totalBookings, totalPayments] = await Promise.all([
      orderIds.length > 0
        ? this.prisma.booking.findMany({
            where: { orderId: { in: orderIds } },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: { id: true, code: true, status: true, amount: true, currency: true, createdAt: true },
          })
        : Promise.resolve([]),
      orderIds.length > 0
        ? this.prisma.payment.findMany({
            where: { orderId: { in: orderIds } },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: { id: true, code: true, status: true, amount: true, currency: true, createdAt: true },
          })
        : Promise.resolve([]),
      this.prisma.order.count({ where: { customerId, sellerPartnerId: partnerId } }),
      orderIds.length > 0
        ? this.prisma.booking.count({ where: { orderId: { in: orderIds } } })
        : Promise.resolve(0),
      orderIds.length > 0
        ? this.prisma.payment.count({ where: { orderId: { in: orderIds } } })
        : Promise.resolve(0),
    ]);

    const result: any = {
      ...customer,
      orders, bookings, payments,
      summary: { totalOrders, totalBookings, totalPayments },
      _tier: tier,
    };

    // Pro-only: relation fields
    if (tier === "PRO") {
      const relation = await this.prisma.partnerCustomerRelation.findUnique({
        where: { partnerId_customerId: { partnerId, customerId } },
      });
      if (relation) {
        result._relation = {
          id: relation.id, lifecycle: relation.lifecycle, leadSource: relation.leadSource,
          tags: relation.tags, notes: relation.notes, assignedTo: relation.assignedTo,
        };
      }
    }

    return result;
  }

  /**
   * Step 3.5C — Storefront Pro direct customer intake.
   * GATED: only PRO tier can use direct intake.
   * Creates canonical Customer (if needed) + PartnerCustomerRelation in one transaction.
   * Server-scoped: actor.partnerId is the ONLY source of partner scope.
   */
  async intakePartnerCustomer(
    partnerActor: { partnerId?: string | null },
    input: {
      firstName?: string;
      lastName?: string;
      companyName?: string;
      email: string;
      phone?: string;
      leadSource?: string;
      lifecycle?: string;
      tags?: string[];
      notes?: string;
      assignedTo?: string;
      initialNote?: string;
    },
    actorUsername?: string,
  ) {
    const partnerId = this.assertPartnerActor(partnerActor);
    const tier = await this.getCrmTier(partnerId);
    if (tier !== "PRO") {
      throw new ForbiddenException("Direct customer intake requires Storefront Pro CRM entitlement");
    }

    const partner = await this.prisma.partner.findUnique({ where: { id: partnerId }, select: { id: true } });
    if (!partner) throw new NotFoundError(`Partner ${partnerId} not found`);

    const email = normalizeEmail(input.email);

    return this.prisma.$transaction(async (tx) => {
      const canonicalPhone = normalizePhoneE164(input.phone);
      // M4.6: лок ДО проверок (см. lockCustomerIdentityKeys).
      await this.lockCustomerIdentityKeys(tx, { email, canonicalPhone });
      let customerId: string;
      let customerCreated = false;

      const existing = await tx.customer.findUnique({ where: { email }, select: { id: true } });
      if (existing) {
        customerId = existing.id;
      } else {
        // M4.2 (ADR-0016): duplicate-prevention guard по canonical телефону —
        // email-keyed reuse остаётся (выше), но новый Customer с телефоном,
        // уже принадлежащим существующему клиенту, не создаётся (reject:
        // staff переиспользует существующего клиента явно, никакого
        // автослияния/автоподстановки чужого email).
        if (canonicalPhone) {
          const phoneOwners = await findCustomerIdsByCanonicalPhone(tx, canonicalPhone);
          if (phoneOwners.length > 0) {
            throw new ConflictError("Customer with this phone already exists");
          }
        }
        const code = await this.ids.nextCode(tx, "CUS");
        const customer = await tx
          .customer.create({
            data: {
              code,
              type: input.companyName ? "COMPANY" : "PERSON",
              firstName: input.firstName ?? null,
              lastName: input.lastName ?? null,
              companyName: input.companyName ?? null,
              email,
              phone: input.phone ?? null,
              phoneCanonical: canonicalPhone,
              status: "ACTIVE",
              version: 1,
            },
            select: { id: true, code: true },
          })
          .catch((error) => this.rethrowIdentityRace(error));
        customerId = customer.id;
        customerCreated = true;

        await tx.customerHistory.create({
          data: {
            customerId: customer.id,
            action: "created",
            to: "ACTIVE",
            actorId: partnerId,
            actorName: actorUsername ?? null,
            comment: "Storefront Pro direct intake (Step 3.5C)",
          },
        });

        await this.eventBus.emit(tx, {
          aggregateType: "Customer",
          aggregateId: customer.id,
          eventType: DomainEvents.CustomerCreated,
          payload: {
            customerId: customer.id,
            code: customer.code,
            name: input.companyName ?? `${input.firstName ?? ""} ${input.lastName ?? ""}`.trim(),
          } as CustomerEventPayload,
        });
      }      const existingRelation = await tx.partnerCustomerRelation.findUnique({
        where: { partnerId_customerId: { partnerId, customerId } },
      });

      let relationCreated = false;
      let relation: any;

      if (existingRelation) {
        // Step 3.5C: REUSE existing relation (no throw)
        relation = existingRelation;
      } else {
        relation = await tx.partnerCustomerRelation.create({
          data: {
            partnerId, customerId,
            leadSource: input.leadSource ?? "DIRECT",
            lifecycle: input.lifecycle ?? "LEAD",
            tags: input.tags ?? [],
            notes: input.notes ?? null,
            assignedTo: input.assignedTo ?? null,
          },
        });
        relationCreated = true;

        await tx.partnerCustomerRelationHistory.create({
          data: {
            relationId: relation.id,
            action: "created",
            to: "ACTIVE",
            actorId: partnerId,
            actorName: actorUsername ?? null,
            comment: `Direct intake (leadSource: ${input.leadSource ?? "DIRECT"})`,
          },
        });
      }

      // Phase 3 Round 2D: optional initial OperationalNote (same transaction)
      const noteText = normalizeInitialNote(input.initialNote);
      let initialNote: any = null;
      if (noteText && customerCreated) {
        initialNote = await tx.operationalNote.create({
          data: {
            entityType: "Customer",
            entityId: customerId,
            text: noteText,
            visibility: "INTERNAL",
            authorUserId: null,
            authorName: actorUsername ?? null,
          },
        });
      }

      return { customerId, relationId: relation.id, customerCreated, relationCreated, tier, initialNote };
    });
  }

  /**
   * Step 3.5C — Storefront Pro relation update.
   * GATED: only PRO tier can update relation fields.
   * Server-scoped: actor.partnerId is the ONLY source of partner scope.
   */
  async updatePartnerRelation(
    relationId: string,
    partnerActor: { partnerId?: string | null },
    input: { status?: EntityStatus; lifecycle?: string; tags?: string[]; notes?: string; assignedTo?: string },
    actorUsername?: string,
  ) {
    const partnerId = this.assertPartnerActor(partnerActor);
    const tier = await this.getCrmTier(partnerId);
    if (tier !== "PRO") {
      throw new ForbiddenException("Relation management requires Storefront Pro CRM entitlement");
    }

    const existing = await this.prisma.partnerCustomerRelation.findUnique({ where: { id: relationId } });
    if (!existing) throw new NotFoundError(`Partner-Customer relation ${relationId} not found`);

    if (existing.partnerId !== partnerId) {
      throw new ForbiddenException(`Relation ${relationId} does not belong to partner ${partnerId}`);
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const relation = await tx.partnerCustomerRelation.update({
        where: { id: relationId },
        data: {
          status: input.status ?? existing.status,
          lifecycle: input.lifecycle ?? existing.lifecycle,
          tags: input.tags ?? existing.tags,
          notes: input.notes ?? existing.notes,
          assignedTo: input.assignedTo ?? existing.assignedTo,
          version: { increment: 1 },
        },
      });

      await tx.partnerCustomerRelationHistory.create({
        data: {
          relationId, action: "update",
          from: existing.status, to: relation.status,
          fields: input as Prisma.InputJsonValue,
          actorId: partnerId,
          actorName: actorUsername ?? null,
          comment: "Storefront Pro CRM relation updated (Step 3.5C)",
        },
      });

      return relation;
    });

    return result;
  }

  // ── Step 3.5C — Platform CRM Admin Intake ──────────────────────────────

  /**
   * Platform CRM admin intake: creates/ensures Customer identity + PartnerCustomerRelation
   * for an explicit partnerId. Unlike intakePartnerCustomer (partner-context), this method
   * does NOT require actor.partnerId — it takes partnerId explicitly.
   * No PRO-tier gating: Platform CRM admins can intake for any partner.
   */
  async platformIntakeCustomer(
    partnerId: string,
    input: {
      firstName?: string;
      lastName?: string;
      companyName?: string;
      email: string;
      phone?: string;
      leadSource?: string;
      lifecycle?: string;
      tags?: string[];
      notes?: string;
      assignedTo?: string;
      initialNote?: string;
    },
    actorUsername?: string,
  ) {
    const partner = await this.prisma.partner.findUnique({ where: { id: partnerId }, select: { id: true, name: true } });
    if (!partner) throw new NotFoundError(`Partner ${partnerId} not found`);

    const email = normalizeEmail(input.email);

    return this.prisma.$transaction(async (tx) => {
      const canonicalPhone = normalizePhoneE164(input.phone);
      // M4.6: лок ДО проверок (см. lockCustomerIdentityKeys).
      await this.lockCustomerIdentityKeys(tx, { email, canonicalPhone });
      let customerId: string;
      let customerCreated = false;

      const existing = await tx.customer.findUnique({ where: { email }, select: { id: true } });
      if (existing) {
        customerId = existing.id;
      } else {
        // M4.2 (ADR-0016): duplicate-prevention guard по canonical телефону
        // (см. intakePartnerCustomer) — reject без автослияния.
        if (canonicalPhone) {
          const phoneOwners = await findCustomerIdsByCanonicalPhone(tx, canonicalPhone);
          if (phoneOwners.length > 0) {
            throw new ConflictError("Customer with this phone already exists");
          }
        }
        const code = await this.ids.nextCode(tx, "CUS");
        const customer = await tx
          .customer.create({
            data: {
              code,
              type: input.companyName ? "COMPANY" : "PERSON",
              firstName: input.firstName ?? null,
              lastName: input.lastName ?? null,
              companyName: input.companyName ?? null,
              email,
              phone: input.phone ?? null,
              phoneCanonical: canonicalPhone,
              status: "ACTIVE",
              version: 1,
            },
            select: { id: true, code: true },
          })
          .catch((error) => this.rethrowIdentityRace(error));
        customerId = customer.id;
        customerCreated = true;

        await tx.customerHistory.create({
          data: {
            customerId: customer.id,
            action: "created",
            to: "ACTIVE",
            actorId: actorUsername ?? null,
            actorName: actorUsername ?? null,
            comment: "Platform CRM admin intake (Step 3.5C)",
          },
        });

        await this.eventBus.emit(tx, {
          aggregateType: "Customer",
          aggregateId: customer.id,
          eventType: DomainEvents.CustomerCreated,
          payload: {
            customerId: customer.id,
            code: customer.code,
            name: input.companyName ?? `${input.firstName ?? ""} ${input.lastName ?? ""}`.trim(),
          } as CustomerEventPayload,
        });
      }

      const existingRelation = await tx.partnerCustomerRelation.findUnique({
        where: { partnerId_customerId: { partnerId, customerId } },
      });

      let relationCreated = false;
      let relation: any;

      if (existingRelation) {
        // Step 3.5C: REUSE existing relation (no throw)
        relation = existingRelation;
      } else {
        relation = await tx.partnerCustomerRelation.create({
          data: {
            partnerId, customerId,
            leadSource: input.leadSource ?? "DIRECT",
            lifecycle: input.lifecycle ?? "LEAD",
            tags: input.tags ?? [],
            notes: input.notes ?? null,
            assignedTo: input.assignedTo ?? null,
          },
        });
        relationCreated = true;

        await tx.partnerCustomerRelationHistory.create({
          data: {
            relationId: relation.id,
            action: "created",
            to: "ACTIVE",
            actorId: actorUsername ?? null,
            actorName: actorUsername ?? null,
            comment: `Platform CRM admin intake (leadSource: ${input.leadSource ?? "DIRECT"})`,
          },
        });
      }

      // Optional initial OperationalNote (same transaction)
      const noteText = normalizeInitialNote(input.initialNote);
      let initialNote: any = null;
      if (noteText && customerCreated) {
        initialNote = await tx.operationalNote.create({
          data: {
            entityType: "Customer",
            entityId: customerId,
            text: noteText,
            visibility: "INTERNAL",
            authorUserId: null,
            authorName: actorUsername ?? null,
          },
        });
      }

      return {
        customerId,
        relationId: relation.id,
        customerCreated,
        relationCreated,
        partnerName: partner.name,
        initialNote,
      };
    });
  }

  // ── Customer 360 scoped exports (no pagination) ──────────────────────

  async exportCustomerOrders(customerId: string, status?: string) {
    const where: any = { customerId, acquisitionSource: { not: 'PARTNER_STOREFRONT' as const } };
    if (status) where.status = status;
    const rows = await this.prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, referenceNumber: true, status: true, paymentStatus: true,
        amount: true, paidAmount: true, currency: true, createdAt: true, updatedAt: true,
        sellerPartnerId: true,
      },
    });
    // Enrich with partner name
    const partnerIdsRaw: (string | null)[] = rows.map(r => r.sellerPartnerId);
    const partnerIds: string[] = partnerIdsRaw.filter((p): p is string => !!p);
    const partners = partnerIds.length > 0 ? await this.prisma.partner.findMany({ where: { id: { in: partnerIds } }, select: { id: true, name: true } }) : [];
    const partnerMap = new Map(partners.map(p => [p.id, p.name]));
    return { rows: rows.map(r => ({ ...r, partnerName: partnerMap.get(r.sellerPartnerId ?? '') ?? '' })) };
  }

  async exportCustomerBookings(customerId: string, bookingStatus?: string) {
    // Get all Marketplace-scoped order IDs for this customer
    const orderIds = (await this.prisma.order.findMany({ where: { customerId, acquisitionSource: { not: 'PARTNER_STOREFRONT' as const } }, select: { id: true } })).map(o => o.id);
    if (orderIds.length === 0) return { rows: [] };
    const where: any = { orderId: { in: orderIds } };
    if (bookingStatus) where.status = bookingStatus;
    const rows = await this.prisma.booking.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, referenceNumber: true, status: true, amount: true, currency: true,
        orderId: true, productId: true, createdAt: true, updatedAt: true, serviceDate: true,
      },
    });
    // Enrich with order code
    const allOrders = await this.prisma.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, code: true, referenceNumber: true, number: true } });
    const orderMap = new Map(allOrders.map(o => [o.id, { referenceNumber: o.referenceNumber, number: o.number }]));
    return { rows: rows.map(r => ({ ...r, orderCode: orderMap.get(r.orderId)?.referenceNumber ?? '', orderNumber: orderMap.get(r.orderId)?.number ?? '' })) };
  }

  async exportCustomerPayments(customerId: string, paymentStatus?: string) {
    // Canonical payment resolution: direct + order-derived, deduped — Marketplace scope only
    const allOrderIds = (await this.prisma.order.findMany({ where: { customerId, acquisitionSource: { not: 'PARTNER_STOREFRONT' as const } }, select: { id: true } })).map(o => o.id);
    const paymentSelect = { id: true, code: true, referenceNumber: true, status: true, amount: true, currency: true, orderId: true, paymentMethod: true, createdAt: true, paidAt: true } as const;
    const directWhere: any = { customerId };
    if (paymentStatus) directWhere.status = paymentStatus;
    const orderWhere: any = allOrderIds.length > 0 ? { orderId: { in: allOrderIds } } : { orderId: '__none__' };
    if (paymentStatus) orderWhere.status = paymentStatus;
    const [direct, orderDerived] = await Promise.all([
      this.prisma.payment.findMany({ where: directWhere, select: paymentSelect }),
      allOrderIds.length > 0 ? this.prisma.payment.findMany({ where: orderWhere, select: paymentSelect }) : Promise.resolve([]),
    ]);
    const map = new Map<string, typeof direct[number]>();
    for (const p of orderDerived) map.set(p.id, p);
    for (const p of direct) map.set(p.id, p);
    // Platform Marketplace scope: exclude payments linked to Storefront orders
    const scopedOrderSet = new Set(allOrderIds);
    const rows = Array.from(map.values()).filter((p) => {
      if (!p.orderId) return true; // direct payments without order link
      return scopedOrderSet.has(p.orderId);
    });
    // Enrich with order code
    const enrichOrderIds = [...new Set(rows.map(r => r.orderId).filter(Boolean))];
    const orders = enrichOrderIds.length > 0 ? await this.prisma.order.findMany({ where: { id: { in: enrichOrderIds } }, select: { id: true, code: true, referenceNumber: true, number: true } }) : [];
    const enrichOrderMap = new Map(orders.map(o => [o.id, { referenceNumber: o.referenceNumber, number: o.number }]));
    return { rows: rows.map(r => ({
      ...r,
      orderCode: enrichOrderMap.get(r.orderId ?? '')?.referenceNumber ?? '',
      orderNumber: enrichOrderMap.get(r.orderId ?? '')?.number ?? '',
    })) };
  }

  async exportCustomerPartners(customerId: string) {
    const relations = await this.prisma.partnerCustomerRelation.findMany({
      where: { customerId },
      include: { partner: { select: { id: true, name: true, status: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const partnerIds = relations.map(r => r.partnerId);
    if (partnerIds.length === 0) return { rows: [] };
    // Get Marketplace-scoped orders with sellerPartnerId for this customer
    const customerOrders: any[] = await (this.prisma.order.findMany({
      where: { customerId, acquisitionSource: { not: 'PARTNER_STOREFRONT' as const } } as any,
      select: { id: true, sellerPartnerId: true, amount: true },
    }) as any);
    // Compute per-partner order count and amount
    const orderCountMap = new Map<string, number>();
    const amountMap = new Map<string, number>();
    const orderIdsByPartner = new Map<string, string[]>();
    for (const o of customerOrders) {
      const pid = o.sellerPartnerId ?? '';
      if (!partnerIds.includes(pid)) continue;
      orderCountMap.set(pid, (orderCountMap.get(pid) ?? 0) + 1);
      amountMap.set(pid, (amountMap.get(pid) ?? 0) + (o.amount ?? 0));
      const ids = orderIdsByPartner.get(pid) ?? [];
      ids.push(o.id);
      orderIdsByPartner.set(pid, ids);
    }
    // Compute per-partner booking counts
    const bookingCountMap = new Map<string, number>();
    for (const [pid, oids] of orderIdsByPartner) {
      if (oids.length === 0) continue;
      const count = await this.prisma.booking.count({ where: { orderId: { in: oids } } });
      bookingCountMap.set(pid, count);
    }
    return { rows: relations.map(r => ({
      partnerId: r.partnerId,
      partnerName: r.partner.name,
      partnerStatus: r.partner.status,
      orderCount: orderCountMap.get(r.partnerId) ?? 0,
      totalBookings: bookingCountMap.get(r.partnerId) ?? 0,
      totalAmount: amountMap.get(r.partnerId) ?? 0,
      currency: 'AZN',
    })) };
  }
}
