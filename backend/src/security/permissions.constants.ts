import type { RoleCode } from "../generated/prisma/enums";

/**
 * Каталог granular permissions (RBAC Matrix Baseline 1.3 §4).
 * Правило: НЕ заменять всё одним `domain:write` — права гранулярные.
 * Каталог расширяется по мере добавления доменов (Sales/Finance в Phase 2).
 */
export const PERMISSIONS = {
  // ── Geography (Master Geography: Country/City/Resort/Airport) ──────────
  "geography.read": "Чтение географического справочника",
  "geography.create": "Создание записей географического справочника",
  "geography.update": "Изменение записей географического справочника",
  "geography.delete": "Удаление записей географического справочника",
  // ── Hotel directory (Справочники → Отели) ─────────────────────────────
  "hotel_directory.read": "Чтение гостиничного справочника",
  "hotel_directory.create": "Создание записей гостиничного справочника",
  "hotel_directory.update": "Изменение записей гостиничного справочника",
  "hotel_directory.delete": "Удаление записей гостиничного справочника",
  // Конструктор туров: партнёр предлагает запись справочника (тип номера/вида)
  // со статусом PENDING — утверждает модератор (approve/merge/reject).
  "catalog.dictionary.propose": "Предложение записи справочника типов/видов (PARTNER, PENDING → модерация)",
  "catalog.dictionary.manage": "Создание, изменение и удаление записей справочников (только ADMIN)",
  // ── Catalog ───────────────────────────────────────────────────────────
  "catalog.product.read": "Чтение продуктов",
  "catalog.product.read_for_moderation": "Чтение продуктов для модерации (MODERATOR)",
  "catalog.product.write": "Создание/изменение продуктов",
  "catalog.product.publish": "Публикация/архивация продукта",
  "catalog.product.submit_moderation": "Отправка продукта на модерацию",
  "catalog.product.create_own": "Создание собственного draft Product (PARTNER)",
  "catalog.product.update_own_draft": "Редактирование собственного draft Product (PARTNER)",
  "catalog.product.read_own": "Чтение собственных продуктов (PARTNER)",
  "catalog.product.channels_own": "Управление каналами публикации собственного Product (own-scope)",
  // Step 1.8A: Service Unit publication — ОТДЕЛЬНАЯ publication authority.
  // Юнит — child-entity Product (create/update/read переиспользуют catalog.product.*
  // own-scope, §22), но publish/archive — отдельное право: PARTNER НЕ имеет
  // (как и catalog.product.publish), только staff/ADMIN; гейт — родительский
  // Product PUBLISHED (§15). Смешивать с catalog.product.publish нельзя — юнит
  // имеет собственный lifecycle DRAFT → PUBLISHED → ARCHIVED.
  "catalog.service_unit.publish": "Публикация/архивация Service Unit (Catalog publication authority, гейт: Product PUBLISHED)",
  // Step 1.8B: Rate Plan commercial-state authority (archive/activate). Rate Plan —
  // child-entity Product (create/update/read переиспользуют catalog.product.* own-scope),
  // публикация наследуется из родительской цепочки (Product/ServiceUnit), поэтому здесь
  // только soft commercial state (ACTIVE → ARCHIVED / обратно). PARTNER НЕ имеет
  // (как service_unit.publish) — staff/ADMIN команды.
  "catalog.rate_plan.publish": "Архивация/активация Rate Plan (soft commercial state, staff/ADMIN)",
  "catalog.category.write": "Управление категориями",
  "catalog.category_schema.read": "Чтение Category Schema (конфигурации категорий)",
  "catalog.category_schema.write": "Управление Category Schema (только ADMIN)",
  // Step 1.8 (clarification): Partner-safe read ACTIVE Category Schema для dynamic
  // Product form. PARTNER НЕ получает внутреннее category_schema.read — только это
  // отдельное право (ACTIVE, editor-контракт, без admin/internal metadata).
  "catalog.category_schema.read_active_for_product_edit": "Чтение ACTIVE Category Schema для формы создания Product (PARTNER)",
  "catalog.availability.write": "Управление availability",

  // ── Catalog media (Step 1.2, RBAC Matrix §3.1) ────────────────────────
  "catalog.media.upload_own": "Загрузка media собственного Product (PARTNER)",
  "catalog.media.update_own": "Обновление media собственного Product (PARTNER)",
  "catalog.media.delete_own": "Удаление media собственного Product (PARTNER)",
  "catalog.media.reorder_own": "Изменение порядка media собственного Product (PARTNER)",
  "catalog.media.set_primary_own": "Назначение primary image собственного Product (PARTNER)",
  "catalog.media.read_for_moderation": "Чтение media для модерации (MODERATOR)",

  // ── CRM ───────────────────────────────────────────────────────────────
  "crm.activity.read": "Чтение CRM Activity Timeline (customer/partner activity feeds)",
  "crm.customer.read": "Чтение клиентов",
  "crm.customer.write": "Создание/изменение клиентов",
  "crm.contact.write": "Управление контактами",
  "crm.company.write": "Управление компаниями",
  "crm.partner.read": "Чтение партнёров (CRM)",
  "crm.partner.write": "Управление партнёрами",
  "crm.supplier.write": "Управление поставщиками",
  // Supplier API (search/sync): коды уже требовались @RequirePermissions в
  // supplier.controller.ts, но не были объявлены — fail-closed 403 для всех
  // ролей (включая ADMIN). Объявлены в миграции 20261025150000.
  "supplier.search.read": "Чтение поиска/офферов поставщиков",
  "supplier.search.manage": "Запуск синхронизации и управление кэшем поставщиков",
  // Step 3.5C: Partner own-scope CRM (relations + intake)
  "crm.customer.read_own": "Чтение собственных CRM-отношений (partner own-scope)",
  "crm.customer.create_own": "Прямое добавление клиента/лида в собственный CRM (partner intake)",
  "crm.customer.update_own": "Обновление собственных CRM-отношений (lifecycle/tags/notes)",

  // ── Order ─────────────────────────────────────────────────────────────
  "order.read": "Чтение заказов",
  "order.accept": "Принятие заказа в работу",
  "order.edit_noncritical": "Редактирование некритичных данных заказа",
  "order.request_booking": "Передача заказа в Booking",
  "order.suspend": "Приостановка заказа",
  "order.cancel": "Отмена заказа",
  "order.close": "Закрытие заказа",

  // ── Booking ───────────────────────────────────────────────────────────
  "booking.read": "Чтение бронирований",
  "booking.send_supplier": "Отправка запроса поставщику",
  "booking.confirm": "Подтверждение/отклонение бронирования",
  "booking.request_change": "Запрос изменения бронирования",
  "booking.cancel": "Отмена бронирования",
  // Stage 2 (Booking → Order, Q7): возврат брони в заказ — ОТДЕЛЬНОЕ право
  // (не booking.cancel): round-trip-операция, а не отмена поставщику.
  "booking.return_to_order": "Возврат бронирования в заказ",

  // ── Sales (Phase 2, каталог прав зарезервирован) ─────────────────────
  "sales.lead.read": "Чтение лидов",
  "sales.lead.write": "Управление лидами",
  "sales.opportunity.read": "Чтение сделок",
  "sales.opportunity.write": "Управление сделками",
  "sales.quote.read": "Чтение коммерческих предложений",
  "sales.quote.write": "Управление КП",
  "sales.quote.approve": "Согласование КП",
  "sales.sale.read": "Чтение продаж",
  "sales.sale.write": "Управление продажами",
  "sales.sale.complete": "Завершение продажи",
  // Step 2.2 (N2 review): агрегированный Sales read model (KPI). ТОЛЬКО
  // count-based операционные метрики БЕЗ raw entity labels/IDs — для ролей,
  // которым не нужны raw Lead/Opportunity/Quote/Sale details (ANALYST/MARKETER).
  "sales.kpi.read": "Чтение агрегированного Sales read model (KPI, count-based)",
  // Step 2.3A: Checkout / Commercial Intent context (sales.*). Internal
  // staff-assisted flow; read = detail/history/list, write = create/update/
  // revalidate/cancel. Aggregate-only роли и BUYER/PARTNER/FINANCE НЕ получают
  // raw checkout context (PII-adjacent travelers, frozen money snapshot).
  "sales.checkout.read": "Чтение checkout commercial intent context",
  "sales.checkout.write": "Управление checkout commercial intent context",
  // Supplier Markup Phase 4 §4.3 (Live Sales): server-authoritative
  // индивидуальная скидка к Request (floor customerFinalPrice >= supplierPrice;
  // хранится только в Request.commercialSnapshot → Order, НЕ в MarkupRule/
  // Tariff/Storefront/CommissionPolicy).
  "sales.discount.grant": "Применение индивидуальной скидки к заявке (Live Sales)",

  // ── Finance (Phase 2, каталог прав зарезервирован) ───────────────────
  "finance.payment.read": "Чтение платежей",
  "finance.bonus.read": "Просмотр бонусов менеджеров",
  "finance.payment.write": "Управление платежами",
  // D4 F3 fix: payment lifecycle endpoints (Step 2.12/2.12H) требуют granular
  // create/manage — эти ключи отсутствовали в каталоге и НЕ выдавались ни одной
  // роли (403 для всех, включая ADMIN): payment initiation/confirm/fail/cancel
  // были недостижимы через API. Добавлены в каталог и выданы FINANCE.
  "finance.payment.create": "Создание платежа (инициация, Step 2.12H)",
  "finance.payment.manage": "Управление платежом (confirm/fail/cancel)",
  "finance.payment.delete": "Удаление ошибочных платежей",
  "finance.refund.read": "Чтение возвратов",
  "finance.refund.delete": "Удаление ошибочных возвратов",
  // Step 2.13: Refund runtime — create/process/fail (lifecycle execution).
  // approve (согласование REQUESTED → APPROVED) — отдельное право
  // finance.refund.approve (шаг approval workflow, как в каталоге 2.10).
  "finance.refund.write": "Управление возвратами (создание)",
  "finance.refund.approve": "Согласование возвратов",
  // D4 F3 fix: refund process/fail endpoint требует finance.refund.execute —
  // ключ отсутствовал (403 для всех); добавлен в каталог и выдан FINANCE.
  "finance.refund.execute": "Исполнение возврата (process/fail)",
  "finance.dispute.read": "Чтение споров",
  "finance.dispute.write": "Управление спорами (открытие/закрытие)",
  "finance.invoice.read": "Чтение счетов",
  "finance.invoice.write": "Выставление счетов",
  "finance.commission.read": "Чтение комиссий",
  "finance.commission.write": "Управление комиссиями",
  "finance.commission.manage": "Управление Commission Policy (master data, Step 2.14E)",
  "finance.currency.manage": "Управление валютами",
  "finance.exchange_rate.manage": "Управление курсами",
  "finance.tax.manage": "Управление налогами",
  // UNIFIED FINANCE CENTER Phase 1: supplier-specific FX rates «1 source = N AZN»
  // (пара supplier × sourceCurrency). Read — просмотр текущих курсов и истории;
  // manage — установка/изменение текущего курса (append-only history, admin UI).
  "finance.fx_rate.read": "Чтение курсов поставщиков к AZN (SupplierFxRate)",
  "finance.fx_rate.manage": "Управление курсами поставщиков к AZN (SupplierFxRate)",
  // UNIFIED FINANCE CENTER Phase 2: supplier obligations + payouts. Read/write
  // разделены: read — просмотр обязательств/выплат; obligation.manage —
  // cancel/adjust; supplier_payout.manage — создание partial payout.
  "finance.obligation.read": "Чтение обязательств поставщиков (SupplierObligation)",
  "finance.obligation.manage": "Управление обязательствами поставщиков (cancel/adjust)",
  "finance.supplier_payout.read": "Чтение выплат поставщикам (SupplierPayout)",
  "finance.supplier_payout.manage": "Создание выплат поставщикам (SupplierPayout)",
  // Finance completion: отдельное право подтверждения исполнения выплаты
  // (PENDING → CONFIRMED). Регистрация/распределение/отмена — supplier_payout.manage.
  "finance.supplier_payment.confirm": "Подтверждение исполнения платежа поставщику",
  // UNIFIED FINANCE CENTER Phase 3: сводные KPI (overview) Finance Center —
  // read-only агрегаты обязательств/выплат/маржи/поступлений/долгов. Отдельный
  // least-privilege: payment-read НЕ даёт overview; overview НЕ даёт payout-write.
  "finance.overview.read": "Чтение сводных финансовых KPI (Finance Overview)",
  "finance.deal.amounts.write": "Редактирование суммы продажи и себестоимости услуги в сделке",
  // Step 2.10A: LedgerTransaction read (Finance Center ledger view). Write —
  // только внутренний LedgerService (нет публичного write-эндпоинта).
  "finance.ledger.read": "Чтение LedgerTransaction (Finance Center)",
  // Step 2.10B: ProviderFee/Settlement/Payout read (Finance Center views).
  // Write — только внутренний SettlementService (нет публичного write-эндпоинта).
  "finance.provider_fee.read": "Чтение ProviderFee (Finance Center)",
  "finance.settlement.read": "Чтение Settlement (Finance Center)",
  "finance.settlement.manage": "Подтверждение финансового закрытия заказа (штраф/аннулирование)",
  "finance.settlement.approve": "Утверждение расчёта отмены сделки",
  "finance.payout.read": "Чтение Payout (Finance Center)",

  // ── Pricing (Supplier Markup, design §12 / STRICT PROMPT §23, Gate J) ───
  // НЕ зависит от supplier.search.* (undeclared → fail-closed 403, audit
  // дефект): admin markup UI использует только эти два канонических права.
  "pricing.markup.read": "Чтение MarkupRule и матрицы наценок",
  "pricing.markup.manage": "Управление MarkupRule (master data, DRAFT→ACTIVE→ARCHIVED)",

  // ── Communication (Step 1.16, canonical CML-*) ─────────────────────────
  // Узкие права: internal staff — read/create (заметки и зафиксированные
  // сообщения по business context); BUYER/PARTNER — только own-scope
  // read_own (не-NOTE/не-INTERNAL по доказанной linkage). Никакой permission
  // explosion, никаких широких internal CRM прав через communication (§34).
  "communication.read": "Чтение communications (internal staff, cross-domain context)",
  "communication.create": "Создание communication по business context (internal staff)",
  "communication.read_own": "Чтение собственных communications (BUYER/PARTNER own-scope)",
  // Step 2.2E: peer-запись в СВОИ pre-sale conversations (open + send).
  // Message ownership остаётся Communication; permission защищает context
  // creation/access, не создавая параллельных reverse-message прав (§24).
  "communication.write_own": "Открытие/отправка в собственные pre-sale conversations (BUYER/PARTNER own-scope)",

  // ── Reverse Marketplace capabilities (Step 2.2A, reverse.*) ────────────
  // Узкие own-scope права PARTNER: управление СВОИМИ Seller Commercial
  // Capability declarations (service categories + destination coverage +
  // accepts-requests + lifecycle). Никаких широких internal прав; BUYER и
  // staff-роли (кроме ADMIN по convention ALL_PERMISSIONS) НЕ получают —
  // partner-own контракт дополнительно гейтится ролью в сервисе (403).
  "reverse.capability.read_own": "Чтение собственных Seller Commercial Capabilities (own-scope)",
  "reverse.capability.write_own": "Создание/изменение/деактивация собственных Seller Commercial Capabilities (own-scope)",
  // Step 2.2B: BuyerRequest — BUYER own-scope. PARTNER/Seller НЕ получают
  // (доступ к запросам — только после server-authoritative distribution 2.2C).
  "reverse.request.read_own": "Чтение собственных Buyer Requests (BUYER own-scope)",
  "reverse.request.write_own": "Создание/изменение/сабмит/отмена собственных Buyer Requests (BUYER own-scope)",
  // Step 2.2C: Matching & Distribution — reverse.*. Системная команда
  // matching run (только ADMIN/система; Seller НЕ может self-match).
  "reverse.match.run": "Запуск server-authoritative matching/distribution для BuyerRequest (system command)",
  "reverse.distribution.read_own": "Чтение СВОИХ distributed Buyer Requests (Seller own-scope inbox)",
  // Step 2.2D: SellerProposal — reverse.*. Seller own-scope write (create/list/
  // get/update/submit/withdraw СВОИХ proposals на распределённые requests);
  // read_own — и для BUYER (proposals своего BuyerRequest, own-request scope).
  "reverse.proposal.read_own": "Чтение СВОИХ Seller Proposals (Seller own-scope; BUYER — proposals своего BuyerRequest)",
  "reverse.proposal.write_own": "Создание/изменение/сабмит/отзыв СВОИХ Seller Proposals (Seller own-scope)",
  // Step 2.2F: выбор/конверсия Proposal в canonical Opportunity. ТОЛЬКО BUYER
  // (владелец BuyerRequest); PARTNER НЕ выбирает свой Proposal (сервис-гейт 403
  // + отсутствие права). Сервер выводит всё (seller/opportunity/source); клиент
  // передаёт только expectedVersion.
  "reverse.proposal.select_own": "Выбор Seller Proposal своего BuyerRequest → конверсия в Opportunity (BUYER own-scope)",

  // ── Account / own profile (Step 1.9, granular own-scope) ──────────────
  "account.profile.read": "Чтение собственного профиля/аккаунта (own-scope)",
  "account.profile.update": "Обновление собственного профиля (own-scope)",

  // ── Buyer Cabinet (Step 1.13, narrow own-scope read-models) ───────────
  // Узкие права: только собственные records через доказанную Buyer linkage
  // (Order.customerId / Booking→Order), read-only, БЕЗ internal CRM/finance прав.
  "account.order.read_own": "Чтение собственных заказов (Buyer Cabinet, own-scope)",
  "account.booking.read_own": "Чтение собственных бронирований (Buyer Cabinet, own-scope)",
  "account.payment.read_own": "Чтение собственных платежей (Buyer Cabinet, own-scope)",
  "account.document.read_own": "Чтение собственных документов (Buyer Cabinet, own-scope)",
  "account.support.read_own": "Чтение собственных обращений поддержки (Buyer Cabinet, own-scope)",

  // ── Partner onboarding (Step 1.10, own-scope + review) ────────────────
  "partner.onboarding.read_own": "Чтение собственной PartnerApplication (own-scope)",
  "partner.onboarding.update_own": "Редактирование собственной PartnerApplication (own-scope)",
  "partner.onboarding.submit_own": "Отправка собственной PartnerApplication на review",
  "partner.onboarding.review": "Review очереди PartnerApplication (start/approve/reject/request changes)",

  // ── Partner Storefront (Step 1.12.1, own-scope) ────────────────────────
  "storefront.read_own": "Чтение собственной Partner Storefront (own-scope)",
  "storefront.create_own": "Создание собственной Partner Storefront (own-scope, explicit provisioning)",
  "storefront.update_own": "Редактирование собственной Partner Storefront (own-scope)",
  "storefront.activate_own": "Активация/деактивация собственной Partner Storefront (own-scope)",
  "storefront.entitlement.manage": "Управление Storefront entitlement (операционная команда; граница будущего Billing domain)",

  // ── Public Seller Identity (Step 1.11, own-scope + moderated review) ───
  "seller_public_profile.read_own": "Чтение собственного PublicSellerProfile/предложений (own-scope)",
  "seller_public_profile.propose": "Создание/редактирование/отправка предложения публичной идентичности (own-scope)",
  "seller_public_profile.review": "Review очереди предложений публичной идентичности",
  "seller_public_profile.approve_alias": "Утверждение VERIFIED_ALIAS (alias продавца)",
  "seller_public_profile.approve_brand": "Утверждение PUBLIC_BRAND (реальный бренд)",
  "seller_public_profile.request_changes": "Запрос изменений в предложении публичной идентичности",
  "seller_public_profile.hide_identity": "Скрытие/восстановление публичной идентичности продавца",

  // ── Operational Notes (Phase 3 Step 3.5, Round 2B) ─────────────────────
  "operational-notes.read": "Чтение operational notes",
  "operational-notes.create": "Создание operational notes",
  "operational-notes.update": "Редактирование operational notes",
  "operational-notes.delete": "Удаление operational notes (soft-delete)",

  // ── Cross-cutting ─────────────────────────────────────────────────────
  "support.read": "Чтение обращений поддержки",
  "support.write": "Обработка обращений поддержки",
  // Step 3.10: granular support case permissions
  "support.case.create": "Создание support cases",
  "support.case.read": "Чтение support cases",
  "support.case.update": "Обновление support cases (status, priority, type, comments)",
  "support.case.assign": "Назначение support cases исполнителю",
  // R13: ADMIN-only controlled soft deletion
  "support.case.delete": "Административное мягкое удаление support cases (только ADMIN)",
  "documents.read": "Чтение документов",
  "documents.write": "Управление документами",
  "settings.read": "Чтение настроек",
  "settings.write": "Управление настройками",
  "audit.read": "Чтение аудита",
  "analytics.read": "Чтение аналитики",
  "reports.read": "Чтение отчётов",
  "moderation.review": "Ревью модерации",
  "moderation.approve": "Одобрение модерации",
  "moderation.reject": "Отклонение модерации",
  "moderation.request_changes": "Запрос изменений в модерации",

  // ── Dashboard / Command Center (Step 3.2, server-side section authority) ──
  // Section-level permissions: page gate = analytics.read;
  // section data authorized via these independent granular permissions.
  "dashboard.executive.read": "Чтение Executive KPIs (GMV, Revenue, Orders, Bookings, AOV, Conversion)",
  "dashboard.operational.read": "Чтение Operational KPIs (Orders Fulfilled, Bookings Confirmed, Funnel)",
  "dashboard.financial.read": "Чтение Financial KPIs (Commission, Reconciliation, Payments)",
  "dashboard.marketplace.read": "Чтение Marketplace KPIs (Sessions, Partners, Customers)",
  "dashboard.catalog.read": "Чтение Catalog Health (Published, Archived, Without Sales, High Demand, Low Conversion)",
  "dashboard.channels.read": "Чтение Channel Health (Marketplace/Storefront GMV, Revenue, Orders, Conversion)",
  "dashboard.attention.read": "Чтение Needs Attention (Pending Confirmations, Failed Payments, Cancellations, Refunds)",
  "dashboard.insights.read": "Чтение AI Decision Feed (Risks, Opportunities, Catalog Insights)",
  "dashboard.customize": "Настройка layout Command Center (save/reset) — не расширяет доступ к данным",

  // ── Marketing (Step 3.8.1, Marketing Center) ─────────────────────────
  // R1/R2 back-port: канонические codes Marketing Center — контроллер гейтит
  // @RequirePermissions этими кодами (marketing.controller.ts), UI (Shell nav,
  // Marketing Center) требует marketing.campaign.read. Живые DB grants
  // документированы Step 3.8.1 closure report (ADMIN/OPERATOR/MARKETER/DIRECTOR).
  "marketing.read": "Чтение маркетинговых данных (агрегированный Marketing read model)",
  "marketing.campaign.read": "Чтение маркетинговых кампаний (Marketing Center page gate)",
  "marketing.campaign.create": "Создание маркетинговых кампаний",
  "marketing.campaign.update": "Обновление маркетинговых кампаний",
  "marketing.campaign.delete": "Удаление маркетинговых кампаний",
  "marketing.audience.read": "Чтение маркетинговых аудиторий",
  "marketing.audience.manage": "Управление маркетинговыми аудиториями",
  "marketing.attribution.read": "Чтение маркетинговых атрибуций",
  "marketing.attribution.manage": "Управление маркетинговыми атрибуциями",

  // ── WhatsApp integration (M1 «Фундамент», whatsapp.*) ───────────────────
  // Решение владельца №7 (мастер-промпт §5 D7): read — внутренние роли;
  // send — операционный контур (ADMIN/OPERATOR/SALES_MANAGER); session.admin
  // и manage — ADMIN/OPERATOR (link/unlink гейтится manage); send.recover —
  // только ADMIN (UNKNOWN «Retry anyway»). Все link/unlink/session/recovery
  // действия обязаны писать audit (security.service.audit).
  "whatsapp.read": "Чтение WhatsApp-интеграции (сессии, контакты, статусы, delivery)",
  "whatsapp.send": "Отправка сообщений в WhatsApp через TravelHUB (операционный контур)",
  "whatsapp.send.recover": "Recovery-отправка UNKNOWN-сообщений («Retry anyway», только ADMIN)",
  "whatsapp.manage": "Управление WhatsApp-интеграцией (link/unlink контактов, параметры)",
  "whatsapp.session.admin": "Администрирование WhatsApp-сессии (connect/disconnect/logout)",

  "request.load.read": "Просмотр собственной нагрузки по заявкам",
  "request.load.read.department": "Просмотр нагрузки отдела продаж",
  "request.assignment.read": "Просмотр назначений заявок",
  "request.assignment.manage": "Управление настройками распределения заявок",
  "request.assignment.reassign": "Ручное переназначение заявок",
  "request.assignment.self_assign": "Взять заявку себе",
  "request.stats.read": "Статистика эффективности менеджеров",
} as const;

export type PermissionCode = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as PermissionCode[];

/**
 * Роль → права (RBAC Matrix Baseline 1.3 §2 «Базовая матрица»).
 * PARTNER/BUYER получают объектный scope дополнительно (partnerId/customerId),
 * здесь — только матричные разрешения.
 */
export const ROLE_PERMISSIONS: Record<RoleCode, PermissionCode[]> = {
  ADMIN: ALL_PERMISSIONS,

  DIRECTOR: [
    "account.profile.read",
    "account.profile.update",
    "catalog.product.read",
    "geography.read",
    "hotel_directory.read",
    "catalog.category_schema.read",
    "supplier.search.read",
    "crm.customer.read",
    "crm.partner.read",
    "order.read",
    "booking.read",
    "sales.lead.read",
    "sales.opportunity.read",
    "sales.quote.read",
    "sales.sale.read",
    "sales.kpi.read",
    // Step 2.3A: DIRECTOR — read-only checkout context (коммерческое намерение
    // по клиентам; без write-команд).
    "sales.checkout.read",
    "finance.payment.read",
    "finance.bonus.read",
    "finance.refund.read",
    "finance.dispute.read",
    "finance.invoice.read",
    "finance.commission.read",
    "finance.ledger.read",
    "finance.provider_fee.read",
    "finance.settlement.read",
    "finance.payout.read",
    // UNIFIED FINANCE CENTER Phase 1: DIRECTOR — read-only oversight курсов
    // поставщиков (manage только FINANCE, зеркало finance.exchange_rate.*).
    "finance.fx_rate.read",
    // UNIFIED FINANCE CENTER Phase 2: DIRECTOR — read-only oversight
    // обязательств/выплат поставщиков (manage/create только FINANCE).
    "finance.obligation.read",
    "finance.supplier_payout.read",
    // UNIFIED FINANCE CENTER Phase 3: DIRECTOR — read-only overview KPI.
    "finance.overview.read",
    // Supplier Markup (design §12): DIRECTOR — read-only oversight матрицы
    // наценок (manage только FINANCE, зеркало finance.commission.* грантов).
    "pricing.markup.read",
    "support.read",
    "support.case.read",
    "documents.read",
    "settings.read",
    "audit.read",
    "analytics.read",
    "reports.read",
    // Step 1.10: DIRECTOR участвует в review Partner onboarding.
    "partner.onboarding.review",
    // Step 1.16: DIRECTOR читает communications (cross-domain контекст).
    "communication.read",
    // Step 3.2: Command Center section authority — DIRECTOR получает все 8 секций.
    "dashboard.executive.read",
    "dashboard.operational.read",
    "dashboard.financial.read",
    "dashboard.marketplace.read",
    "dashboard.catalog.read",
    "dashboard.channels.read",
    "dashboard.attention.read",
    "dashboard.insights.read",
    "dashboard.customize",
    // Phase 3 Step 3.5 Round 2B: DIRECTOR — read-only operational notes.
    "operational-notes.read",
    // Phase 3 Step 3.5.3 Round 2B: DIRECTOR — CRM Activity Timeline read.
    "crm.activity.read",
    // R1/R2 back-port: Step 3.8.1 marketing grants (DB truth, additive-only seed).
    "marketing.read",
    "marketing.campaign.read",
    "marketing.campaign.create",
    "marketing.campaign.update",
    "marketing.campaign.delete",
    "marketing.audience.read",
    "marketing.audience.manage",
    "marketing.attribution.read",
    "marketing.attribution.manage",
    // M1 WhatsApp: DIRECTOR читает статусы интеграции (решение владельца №7).
    "whatsapp.read",
    "request.load.read",
    "request.load.read.department",
    "request.assignment.read",
    "request.assignment.reassign",
    "request.stats.read",
  ],

  FINANCE: [
    "account.profile.read",
    "account.profile.update",
    "catalog.product.read",
    // Step 1.17 review: crm.customer.read отозван — Phase 1 не имеет finance-контракта,
    // которому нужен доступ к клиентским master-данным (invoice/payment endpoints Phase 2).
    // Роль читает финансовые данные через order.read/booking.read (суммы) и получит
    // customer-контекст вместе с Phase-2 finance endpoints по принципу grant-with-endpoint.
    "order.read",
    "order.close",
    "booking.read",
    // Step 2.2 (N2 review): FINANCE сохраняет ТОЛЬКО sales.sale.read (sale-level
    // visibility, финансовая релевантность для будущей сверки); Lead/Opportunity/
    // Quote raw details отозваны (Finance domain ещё отсутствует, business need
    // не доказан). KPI не выдаётся (нет finance-контракта).
    "sales.sale.read",
    "finance.payment.read",
    "finance.bonus.read",
    "finance.payment.write",
    "finance.payment.create",
    "finance.payment.manage",
    "finance.payment.delete",
    // Finance completion: отдельное право подтверждения исполнения выплаты
    // поставщику (миграция 20261025160000).
    "finance.supplier_payment.confirm",
    "finance.refund.read",
    "finance.refund.delete",
    "finance.refund.write",
    "finance.refund.approve",
    "finance.refund.execute",
    "finance.dispute.read",
    "finance.dispute.write",
    "finance.invoice.read",
    "finance.invoice.write",
    "finance.deal.amounts.write",
    "finance.commission.read",
    "finance.commission.write",
    "finance.commission.manage",
    "finance.currency.manage",
    "finance.exchange_rate.manage",
    "finance.tax.manage",
    "finance.ledger.read",
    "finance.provider_fee.read",
    "finance.settlement.read",
    "finance.settlement.manage",
    "finance.settlement.approve",
    "finance.payout.read",
    // UNIFIED FINANCE CENTER Phase 1: FINANCE управляет курсами поставщиков
    // (admin UI/API + history read).
    "finance.fx_rate.read",
    "finance.fx_rate.manage",
    // UNIFIED FINANCE CENTER Phase 2: FINANCE — денежный authority по
    // обязательствам/выплатам поставщиков (read + manage/create).
    "finance.obligation.read",
    "finance.obligation.manage",
    "finance.supplier_payout.read",
    "finance.supplier_payout.manage",
    // UNIFIED FINANCE CENTER Phase 3: FINANCE — overview KPI.
    "finance.overview.read",
    // Supplier Markup (design §12 / Gate J): FINANCE управляет MarkupRule.
    "pricing.markup.read",
    "pricing.markup.manage",
    // Supplier Markup Phase 4 §4.3: FINANCE — денежный authority,
    // применяет/контрололирует индивидуальные скидки заявок.
    "sales.discount.grant",
    "support.read",
    "documents.read",
    "settings.read",
    "audit.read",
    // Step 3.2: FINANCE — Executive + Financial + Attention (payment/refund risks).
    "dashboard.executive.read",
    "dashboard.financial.read",
    "dashboard.attention.read",
    // R1/R2 back-port: analytics.read (Command Center page gate) — migration
    // 20260823150000 grants it to FINANCE; additive-only startup seed pins it.
    "analytics.read",
    // R1/R2 back-port: support.case.read — remediation migration 20260830000000
    // (Step 3.10) grants it explicitly (read-only financial oversight pattern).
    "support.case.read",
    // Phase 3 Step 3.5 Round 2B: FINANCE — read-only operational notes.
    "operational-notes.read",
    // Phase 3 Step 3.5.3 Round 2B: FINANCE — CRM Activity Timeline read.
    "crm.activity.read",
    // M1 WhatsApp: FINANCE читает статусы интеграции (решение владельца №7).
    "whatsapp.read",
  ],

  MARKETER: [
    "account.profile.read",
    "account.profile.update",
    "catalog.product.read",
    // Step 1.17 review: crm.customer.read отозван — Phase 1 не имеет маркетинговых
    // endpoints (leads/opportunities — Phase 2); клиентские master-данные с PII
    // не выдаются без текущего контракта.
    // Step 2.2 (N2 review): raw Sales entity reads ОТОЗВАНЫ (Lead name — display
    // PII-adjacent, маркетингу raw-детали не нужны). Только агрегированный
    // count-based KPI (sales.kpi.read) — без entity labels/IDs/queues.
    "sales.kpi.read",
    "analytics.read",
    "reports.read",
    "settings.read",
    // Step 3.2: Command Center section authority — MARKETER получает Executive + Marketplace + Catalog + Channels + Insights.
    "dashboard.executive.read",
    "dashboard.marketplace.read",
    "dashboard.catalog.read",
    "dashboard.channels.read",
    "dashboard.insights.read",
    "dashboard.customize",
    // Phase 3 Step 3.5 Round 2B: MARKETER — read-only operational notes.
    "operational-notes.read",
    // Phase 3 Step 3.5.3 Round 2B: MARKETER — CRM Activity Timeline read.
    "crm.activity.read",
    // R1/R2 back-port: Step 3.8.1 marketing grants (DB truth, additive-only seed).
    "marketing.read",
    "marketing.campaign.read",
    "marketing.campaign.create",
    "marketing.campaign.update",
    "marketing.campaign.delete",
    "marketing.audience.read",
    "marketing.audience.manage",
    "marketing.attribution.read",
    "marketing.attribution.manage",
    // M1 WhatsApp: MARKETER читает статусы интеграции (решение владельца №7).
    "whatsapp.read",
  ],

  ANALYST: [
    "account.profile.read",
    "account.profile.update",
    "catalog.product.read",
    // Step 1.17 review: crm.customer.read отозван — Phase 1 не имеет analytics endpoints;
    // агрегаты строятся на order.read/booking.read/product.read, а customer-детали
    // (контакты/PII) выдаются только вместе с Phase-2 analytics контрактом.
    "order.read",
    "booking.read",
    // Step 2.2 (N2 review): raw Sales entity reads ОТОЗВАНЫ (Lead name — display
    // PII-adjacent; аналитику нужны агрегаты, не raw-детали). Только count-based
    // KPI (sales.kpi.read) без entity labels/IDs/queues; raw доступ вернётся
    // вместе с Phase-3 analytics контрактом при доказанном business need.
    "sales.kpi.read",
    "finance.payment.read",
    "finance.refund.read",
    "finance.dispute.read",
    "finance.invoice.read",
    "finance.commission.read",
    "finance.ledger.read",
    "finance.provider_fee.read",
    "finance.settlement.read",
    "finance.payout.read",
    // UNIFIED FINANCE CENTER Phase 1: ANALYST — read-only oversight курсов
    // поставщиков (зеркало finance.exchange_rate.* грантов pricing.markup.read).
    "finance.fx_rate.read",
    // UNIFIED FINANCE CENTER Phase 2: ANALYST — read-only oversight
    // обязательств/выплат поставщиков.
    "finance.obligation.read",
    "finance.supplier_payout.read",
    // UNIFIED FINANCE CENTER Phase 3: ANALYST — read-only overview KPI.
    "finance.overview.read",
    // Supplier Markup (design §12): ANALYST — read-only oversight матрицы.
    "pricing.markup.read",
    "support.read",
    "documents.read",
    "settings.read",
    "audit.read",
    "analytics.read",
    "reports.read",
    // Step 3.2: Command Center section authority — ANALYST получает Executive + Operational + Financial + Marketplace + Catalog.
    "dashboard.executive.read",
    "dashboard.operational.read",
    "dashboard.financial.read",
    "dashboard.marketplace.read",
    "dashboard.catalog.read",
    "dashboard.customize",
    // Phase 3 Step 3.5 Round 2B: ANALYST — read-only operational notes.
    "operational-notes.read",
    // Phase 3 Step 3.5.3 Round 2B: ANALYST — CRM Activity Timeline read.
    "crm.activity.read",
    // R1/R2 back-port: support.case.read — remediation migration 20260830000000
    // (Step 3.10) grants it explicitly (read-only data-analysis pattern).
    "support.case.read",
    // M1 WhatsApp: ANALYST читает статусы интеграции (решение владельца №7).
    "whatsapp.read",
  ],

  // Step 1.3 review fix: MODERATOR имеет ТОЛЬКО moderation-права — review/approve/
  // reject/request_changes + read_for_moderation (product/media). БЕЗ catalog.product.publish
  // (прямая публикация запрещена — publish только через controlled Catalog publish
  // transition после moderation decision), БЕЗ catalog.product.read (unrestricted),
  // БЕЗ category/availability write (не контент-редактор за PARTNER).
  // Step 1.3 review fix: MODERATOR имеет ТОЛЬКО moderation-права — review/approve/
  // reject/request_changes + read_for_moderation (product/media). БЕЗ catalog.product.publish
  // (прямая публикация запрещена), БЕЗ catalog.product.read (unrestricted), БЕЗ
  // category/availability write, БЕЗ CRM edit rights (нет crm.partner.write и т.п.).
  // Step 1.11: MODERATOR управляет публичной идентичностью (seller_public_profile.*).
  MODERATOR: [
    "account.profile.read",
    "account.profile.update",
    "catalog.product.read_for_moderation",
    "catalog.media.read_for_moderation",
    "moderation.review",
    "moderation.approve",
    "moderation.reject",
    "moderation.request_changes",
    "seller_public_profile.review",
    "seller_public_profile.approve_alias",
    "seller_public_profile.approve_brand",
    "seller_public_profile.request_changes",
    "seller_public_profile.hide_identity",
    // M1 WhatsApp: MODERATOR читает статусы интеграции (решение владельца №7).
    "whatsapp.read",
  ],

  SALES_MANAGER: [
    "account.profile.read",
    "account.profile.update",
    "catalog.product.read",
    "catalog.product.read_own",
    "crm.customer.read",
    "crm.customer.write",
    "crm.contact.write",
    "geography.read",
    // CRM: форма заявки ищет отели и аэропорты в гостиничном справочнике.
    "hotel_directory.read",
    "crm.partner.read",
    "order.read",
    "finance.settlement.read",
    "finance.settlement.manage",
    "order.accept",
    "order.edit_noncritical",
    "order.request_booking",
    "order.cancel",
    "order.suspend",
    "booking.read",
    "sales.lead.read",
    "sales.lead.write",
    "sales.opportunity.read",
    "sales.opportunity.write",
    "sales.quote.read",
    "sales.quote.write",
    "sales.quote.approve",
    "sales.sale.read",
    "sales.sale.write",
    "sales.sale.complete",
    "sales.kpi.read",
    // Supplier Markup Phase 4 §4.3: SALES_MANAGER — единственная
    // commercial-write роль, применяет индивидуальную скидку (Live Sales)
    // к Request до acceptance клиента.
    "sales.discount.grant",
    // Step 2.3A: SALES_MANAGER — полный operational доступ к checkout intents
    // (create/update/revalidate/cancel + read).
    "sales.checkout.read",
    "sales.checkout.write",
    "finance.overview.read",
    "finance.payment.read",
    "finance.payment.create",
    "finance.obligation.read",
    "finance.supplier_payout.read",
    "finance.supplier_payout.manage",
    "finance.refund.read",
    "finance.refund.write",
    "finance.dispute.read",
    "finance.invoice.read",
    "support.read",
    "documents.read",
    // Step 1.16: SALES_MANAGER фиксирует/читает коммуникации по клиентам.
    "communication.read",
    "communication.create",
    // Phase 3 Step 3.5 Round 2B: R1/R2 back-port — SALES_MANAGER support.case.read
    // (migration 20260830000000, read-only customer-context pattern).
    "support.case.read",
    // Phase 3 Step 3.5 Round 2B: SALES_MANAGER — read + create operational notes.
    "operational-notes.read",
    "operational-notes.create",
    // Phase 3 Step 3.5.3 Round 2B: SALES_MANAGER — CRM Activity Timeline read.
    "crm.activity.read",
    // M1 WhatsApp: SALES_MANAGER читает интеграцию + отправляет сообщения
    // (решение владельца №7: whatsapp.read + whatsapp.send).
    "whatsapp.read",
    "whatsapp.send",
    "request.load.read",
    "request.assignment.self_assign",
  ],

  SALES_HEAD: [
    "account.profile.read",
    "account.profile.update",
    "catalog.product.read",
    "catalog.product.read_own",
    "crm.customer.read",
    "crm.customer.write",
    "crm.contact.write",
    "geography.read",
    "hotel_directory.read",
    "crm.partner.read",
    "crm.activity.read",
    "order.read",
    "finance.settlement.read",
    "finance.settlement.manage",
    "order.request_booking",
    "order.cancel",
    "order.suspend",
    "order.accept",
    "order.edit_noncritical",
    "booking.read",
    "sales.lead.read",
    "sales.lead.write",
    "sales.opportunity.read",
    "sales.opportunity.write",
    "sales.quote.read",
    "sales.quote.write",
    "sales.quote.approve",
    "sales.sale.read",
    "sales.sale.write",
    "sales.sale.complete",
    "sales.kpi.read",
    "sales.discount.grant",
    "sales.checkout.read",
    "sales.checkout.write",
    "finance.overview.read",
    "finance.payment.read",
    "finance.payment.create",
    "finance.obligation.read",
    "finance.supplier_payout.read",
    "finance.supplier_payout.manage",
    "finance.refund.read",
    "finance.refund.write",
    "finance.dispute.read",
    "finance.invoice.read",
    "communication.read",
    "communication.create",
    "documents.read",
    "support.read",
    "support.case.read",
    "operational-notes.read",
    "operational-notes.create",
    "analytics.read",
    "whatsapp.read",
    "whatsapp.send",
    "request.load.read",
    "request.load.read.department",
    "request.assignment.read",
    "request.assignment.manage",
    "request.assignment.reassign",
    "request.assignment.self_assign",
    "request.stats.read",
  ],

  OPERATOR: [
    "account.profile.read",
    "account.profile.update",
    "catalog.product.read",
    "supplier.search.read",
    "crm.customer.read",
    "crm.customer.write",
    "crm.contact.write",
    "crm.partner.read",
    "finance.overview.read",
    "order.read",
    "order.accept",
    "order.edit_noncritical",
    "order.request_booking",
    "order.suspend",
    "order.cancel",
    "booking.read",
    "booking.send_supplier",
    "booking.confirm",
    "booking.request_change",
    "booking.cancel",
    // Stage 2 (Booking → Order): OPERATOR выполняет round-trip возврата
    // (зеркало booking.cancel; ADMIN — по ALL_PERMISSIONS convention).
    "booking.return_to_order",
    "support.read",
    "support.write",
    // Step 3.10: OPERATOR gets full support case CRUD + assignment
    "support.case.create",
    "support.case.read",
    "support.case.update",
    "support.case.assign",
    // R1/R2 back-port: Step 3.8.1 marketing grants (DB truth, additive-only seed).
    "marketing.read",
    "marketing.campaign.read",
    "marketing.campaign.create",
    "marketing.campaign.update",
    "marketing.campaign.delete",
    "marketing.audience.read",
    "marketing.audience.manage",
    "marketing.attribution.read",
    "marketing.attribution.manage",
    "documents.read",
    "documents.write",
    // Step 1.16: OPERATOR фиксирует коммуникации по Order/Booking/Customer.
    "communication.read",
    "communication.create",
    // Step 3.2: OPERATOR — page gate + Operational + Attention (booking SLA).
    "analytics.read",
    "dashboard.operational.read",
    "dashboard.attention.read",
    // Phase 3 Step 3.5 Round 2B: OPERATOR — full CRUD operational notes.
    "operational-notes.read",
    "operational-notes.create",
    "operational-notes.update",
    "operational-notes.delete",
    // Phase 3 Step 3.5.3 Round 2B: OPERATOR — CRM Activity Timeline read.
    "crm.activity.read",
    // M1 WhatsApp: операционный контур (решение владельца №7) — read + send +
    // manage (link/unlink) + session admin (connect/disconnect/logout).
    "whatsapp.read",
    "whatsapp.send",
    "whatsapp.manage",
    "whatsapp.session.admin",
  ],

  // Step 1.3: PARTNER НЕ имеет unrestricted catalog.product.read — только
  // read_own (server-side scope WHERE partnerId = actor.partnerId).
  PARTNER: [
    "account.profile.read",
    "account.profile.update",
    "catalog.product.read_own",
    "catalog.product.create_own",
    "catalog.product.update_own_draft",
    "catalog.product.submit_moderation",
    "catalog.product.channels_own",
    // Конструктор туров: предложение своего типа номера/вида (PENDING → модерация).
    "catalog.dictionary.propose",
    // Step 1.8 (clarification): ТОЛЬКО editor-контракт ACTIVE схемы, НЕ internal
    // category_schema.read (последний отсутствует у PARTNER и не выдаётся).
    "catalog.category_schema.read_active_for_product_edit",
    "catalog.media.upload_own",
    "catalog.media.update_own",
    "catalog.media.delete_own",
    "catalog.media.reorder_own",
    "catalog.media.set_primary_own",
    // Step 1.17 REVIEW FIX: PARTNER НЕ получает internal unscoped read-контракты
    // (crm.customer.read / order.read / booking.read) — они открывают ЧУЖИЕ
    // customers (контакты), orders (traveler PII) и bookings (passenger PII)
    // без object-scope (та же семантика, что revoke для BUYER в Step 1.13: эти
    // контракты — internal/unscoped, только staff-роли). Phase-2 резервные права
    // (sales.sale.read / finance.payment.read / documents.read / support.read)
    // у PARTNER тоже отсутствуют — внешний контур получает только own-scope
    // read-модели (account.*.read_own / communication.read_own), а не будущие
    // internal-контракты по умолчанию.
    // Step 1.10: PARTNER управляет СВОЕЙ PartnerApplication (onboarding), пока
    // partnerId не назначен. Selling-доступ выдаётся ТОЛЬКО approve (см. gates).
    "partner.onboarding.read_own",
    "partner.onboarding.update_own",
    "partner.onboarding.submit_own",
    // Step 1.11: PARTNER предлагает свою публичную идентичность (own-scope),
    // НЕ self-approve и НЕ сам переключает visibilityMode.
    "seller_public_profile.read_own",
    "seller_public_profile.propose",
    // Step 1.12.1: PARTNER управляет СВОЕЙ витриной (own-scope). Узкие права —
    // никаких широких internal Catalog permissions. activate_own покрывает и
    // деактивацию (тот же lifecycle-контроль).
    "storefront.read_own",
    "storefront.create_own",
    "storefront.update_own",
    "storefront.activate_own",
    // Step 1.16: PARTNER читает communications своего Partner-контекста
    // (own-scope, не-NOTE/не-INTERNAL). Никаких широких internal прав.
    "communication.read_own",
    // Step 2.2E: PARTNER открывает/пишет в СВОИ pre-sale conversations
    // (по канонически распределённым Buyer Requests).
    "communication.write_own",
    // Step 2.2A: PARTNER управляет СВОИМИ Reverse Marketplace capabilities
    // (own-scope). Узкие права — без internal Catalog/Sales/CRM прав.
    "reverse.capability.read_own",
    "reverse.capability.write_own",
    // Step 2.2C: PARTNER читает ТОЛЬКО СВОИ распределённые Buyer Requests
    // (server-authoritative distribution; нет global list, нет self-match).
    "reverse.distribution.read_own",
    // Step 2.2D: PARTNER управляет СВОИМИ Seller Proposals (own-scope; только
    // на канонически распределённые requests).
    "reverse.proposal.read_own",
    "reverse.proposal.write_own",
    // Step 3.5C: PARTNER — own-scope CRM (Customer relations + direct intake)
    "crm.customer.read_own",
    "crm.customer.create_own",
    "crm.customer.update_own",
  ],

  // Step 1.3 review fix: BUYER БЕЗ unrestricted internal catalog.product.read —
  // internal/draft Product недоступны до Public Marketplace (отдельный
  // published-public read contract появится с этим шагом).
  // Step 1.9: BUYER получает только own-scope profile-права (аккаунт/профиль).
  // Step 1.13 (Buyer Cabinet): BUYER НЕ получает internal CRM/Order/Booking/Finance
  // права (`crm.customer.read`/`order.read`/`booking.read`/`finance.payment.read`
  // отозваны — это internal/unscoped read-контракты). Вместо них — узкие
  // own-scope read-model права Buyer Cabinet (§15): объектный scope всегда
  // определяется сервером через actor.customerId, никогда через query/body.
  BUYER: [
    "account.profile.read",
    "account.profile.update",
    // Step 2.2B: BUYER создаёт/управляет своими Buyer Requests (own-scope).
    "reverse.request.read_own",
    "reverse.request.write_own",
    // Step 2.2D: BUYER читает proposals СВОИХ Buyer Requests (own-request scope).
    "reverse.proposal.read_own",
    // Step 2.2F: BUYER выбирает Proposal СВОЕГО request (→ canonical Opportunity).
    "reverse.proposal.select_own",
    "account.order.read_own",
    "account.booking.read_own",
    "account.payment.read_own",
    "account.document.read_own",
    "account.support.read_own",
    // Step 1.16: BUYER читает communications своего Customer-контекста
    // (own-scope, не-NOTE/не-INTERNAL).
    "communication.read_own",
    // Step 2.2E: BUYER открывает/пишет в pre-sale conversations СВОИХ
    // Buyer Requests (по распределённым Seller-ам).
    "communication.write_own",
  ],
};
