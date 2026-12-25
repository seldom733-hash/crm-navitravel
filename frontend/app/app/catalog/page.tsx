"use client";

import { WorkspaceKpiPageSkeleton } from "@/components/internal/WorkspaceSkeletons";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, type Page, type Product } from "@/lib/api";
import PageHeader from "@/components/PageHeader";
import StatusBadge from "@/components/StatusBadge";
import Kpi from "@/components/Kpi";
import PanelFrame from "@/components/PanelFrame";
import Pagination from "@/components/Pagination";
import SortableHeader, { type SortDirection } from "@/components/SortableHeader";
import TariffEditor, { newTariffDraft, tariffDraftsFrom, type TariffDraft } from "@/components/TariffEditor";
import { useCan } from "@/lib/use-can";
import { useLocale, formatPrice } from "@/lib/i18n";
import { t } from "@/lib/i18n";
import TableExportButton from "@/components/TableExportButton";
import DateTextInput from "@/components/forms/DateTextInput";

const PRODUCT_TYPES = [
  { code: "TOUR", title: "Тур" },
  { code: "HOTEL", title: "Отель" },
  { code: "SANATORIUM", title: "Санаторий" },
  { code: "FLIGHT", title: "Авиаперелёт" },
  { code: "TRAIN", title: "Ж/д" },
  { code: "EXCURSION", title: "Экскурсия" },
  { code: "GUIDE", title: "Гид" },
  { code: "TRANSFER", title: "Трансфер" },
  { code: "PHOTOGRAPHER", title: "Фотограф" },
];

function CatalogContent({ initialStatus, initialUnsold, initialAvailability, initialSortBy, initialSortDirection }: { initialStatus: string; initialUnsold?: string; initialAvailability?: string; initialSortBy?: string; initialSortDirection?: SortDirection }) {
  const locale = useLocale();
  const tr = (ru: string, az: string, en: string) => (locale === "az" ? az : locale === "en" ? en : ru);
  const productTypeText = (value: string) => ({
    TOUR: tr("Тур", "Tur", "Tour"),
    HOTEL: tr("Отель", "Otel", "Hotel"),
    SANATORIUM: tr("Санаторий", "Sanatoriya", "Sanatorium"),
    FLIGHT: tr("Авиаперелёт", "Aviabilet", "Flight"),
    TRAIN: tr("Ж/д", "Qatar yolu", "Train"),
    EXCURSION: tr("Экскурсия", "Ekskursiya", "Excursion"),
    GUIDE: tr("Гид", "Bələdçi", "Guide"),
    TRANSFER: tr("Трансфер", "Transfer", "Transfer"),
    PHOTOGRAPHER: tr("Фотограф", "Fotoqraf", "Photographer"),
  }[value] ?? value);
  const statusText = (value: string) => ({
    DRAFT: tr("Черновик", "Qaralama", "Draft"),
    COMPLETE: tr("Заполнен", "Doldurulub", "Complete"),
    REVIEWED: tr("Проверен", "Yoxlanılıb", "Reviewed"),
    PUBLISHED: tr("Опубликован", "Dərc edilib", "Published"),
    ARCHIVED: tr("Архивирован", "Arxivlənib", "Archived"),
  }[value] ?? value);
  const [data, setData] = useState<Page<Product> | null>(null);
  const [selected, setSelected] = useState<Product | null>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState(initialStatus);
  const [productType, setProductType] = useState("");
  const [serviceTypeOptions, setServiceTypeOptions] = useState<Array<{ code: string; names?: Record<string, string> }>>([]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [unsold] = useState(initialUnsold);
  const [availability] = useState(initialAvailability);
  // Derived filter labels for display
  const activeFilters: string[] = [];
  if (status) {
    const statusLabels: Record<string, string> = {
      DRAFT: "Черновик",
      COMPLETE: "Заполнен",
      REVIEWED: "Проверен",
      PUBLISHED: "Опубликован",
      ARCHIVED: "Архивирован",
    };
    activeFilters.push(statusLabels[status] ?? `Статус: ${status}`);
  }
  if (unsold === "true") activeFilters.push("Без продаж");
  if (availability === "missing") activeFilters.push("Доступность: Не настроена");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Ролевой UI: публикация — catalog.product.publish; создание — catalog.product.write (матрица: ADMIN/MODERATOR).
  const canPublish = useCan("catalog.product.publish");
  const canWrite = useCan("catalog.product.write");
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ type: "TOUR", title: "", slug: "", description: "" });
  const [initialNote, setInitialNote] = useState("");
  const [tariffs, setTariffs] = useState<TariffDraft[]>([newTariffDraft()]);
  // Ролевой UI: редактирование продукта — catalog.product.write (PATCH /products/:id).
  // UpdateProductDto поддерживает только title/description/tariffs (slug — только при создании).
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState({ title: "", description: "" });

  const [sortBy, setSortBy] = useState<string | undefined>(initialSortBy);
  const [sortDirection, setSortDirection] = useState<SortDirection | undefined>(initialSortDirection);

  const sortState = sortBy ? { sortBy, sortDirection: sortDirection ?? ("desc" as SortDirection) } : null;

  const handleSort = (field: string, direction: SortDirection) => {
    setSortBy(field);
    setSortDirection(direction);
    setPage(1);
  };
  const load = async () => {
    setBusy(true);
    try {
      const qs = new URLSearchParams();
      if (search) qs.set("search", search);
      if (status) qs.set("status", status);
      if (productType) qs.set("type", productType);
      if (unsold) qs.set("unsold", unsold);
      if (availability) qs.set("availability", availability);
      if (sortBy) qs.set("sortBy", sortBy);
      if (sortDirection) qs.set("sortDirection", sortDirection);
      if (dateFrom) qs.set("dateFrom", dateFrom);
      if (dateTo) qs.set("dateTo", dateTo);
      qs.set("page", String(page));
      qs.set("pageSize", "20");
      const res = await api.get<Page<Product>>(`/products?${qs.toString()}`);
      setData(res);
      if (selected && !res.items.some((p) => p.id === selected.id)) setSelected(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    api.get<Array<{ code: string; names?: Record<string, string> }>>("/hotel-directory/service-types")
      .then((rows) => setServiceTypeOptions(Array.isArray(rows) ? rows : []))
      .catch(() => setServiceTypeOptions([]));
  }, []);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, status, productType, unsold, availability, sortBy, sortDirection, page, dateFrom, dateTo]);

  const openDetail = async (id: string) => {
    setShowCreate(false);
    setEditing(false);
    const detail = await api.get<Product>(`/products/${id}`);
    setSelected(detail);
  };

  const openEdit = () => {
    if (!selected) return;
    setEditing(true);
    setEditForm({ title: selected.title, description: selected.description ?? "" });
    setTariffs(tariffDraftsFrom(selected.tariffs ?? []));
  };

  const saveEdit = async () => {
    if (!selected) return;
    if (!editForm.title.trim()) {
      setError("Укажите название продукта");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.patch(`/products/${selected.id}`, {
        title: editForm.title.trim(),
        description: editForm.description.trim() || undefined,
        tariffs: tariffs
          .filter((t) => t.name.trim() && t.price !== "" && !Number.isNaN(Number(t.price)))
          .map((t) => ({ name: t.name.trim(), price: Number(t.price), currency: t.currency || "RUB" })),
      });
      setEditing(false);
      await openDetail(selected.id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const publish = async (id: string) => {
    setError("");
    try {
      await api.post(`/products/${id}/publish`);
      await openDetail(id);
      await load();
    } catch (e) {
      // 403 при смене роли на лету → баннер вместо тихого сбоя
      setError((e as Error).message);
    }
  };

  const archive = async (id: string) => {
    setError("");
    try {
      await api.post(`/products/${id}/archive`);
      await openDetail(id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const createProduct = async () => {
    if (!form.title.trim()) {
      setError("Укажите название продукта");
      return;
    }
    setCreating(true);
    setError("");
    try {
      const created = await api.post<Product>("/products", {
        type: form.type,
        title: form.title.trim(),
        slug: form.slug.trim() || undefined,
        description: form.description.trim() || undefined,
        tariffs: tariffs
          .filter((t) => t.name.trim() && t.price !== "" && !Number.isNaN(Number(t.price)))
          .map((t) => ({ name: t.name.trim(), price: Number(t.price), currency: t.currency || "RUB" })),
        initialNote: initialNote.trim() || undefined,
      });
      setShowCreate(false);
      setForm({ type: "TOUR", title: "", slug: "", description: "" });
      setTariffs([newTariffDraft()]);
      setInitialNote("");
      await load();
      setSelected(created);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const counts = {
    total: data?.total ?? 0,
    published: data?.aggregates?.published ?? 0,
    drafts: data?.aggregates?.drafts ?? 0,
    archived: data?.aggregates?.archived ?? 0,
  };

  return (
    <div className="flex h-full">
      {/* Workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader
          title="Catalog Center"
          breadcrumbs={["Navitravel", "Catalog Center"]}
          actions={
            <div className="flex items-center gap-2">
              {/* Step 3.6B: Platform Create Product removed — Platform is marketplace operator, not seller */}
              <button
                onClick={() => void load()}
                className="rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-medium text-ink/60 transition-colors hover:bg-panel"
              >
                {t("admin.table.refresh", locale)}
              </button>
            </div>
          }
        />

        <div className="space-y-4 p-6">
          <Kpi
            items={[
              { label: t("admin.kpi.total_products", locale), value: counts.total, icon: "📦" },
              { label: t("admin.kpi.published", locale), value: counts.published, icon: "✅", accent: "#059669" },
              { label: t("admin.kpi.drafts", locale), value: counts.drafts, icon: "📝", accent: "#64748b" },
              { label: t("admin.kpi.archived", locale), value: counts.archived, icon: "🗄", accent: "#94a3b8" },
            ]}
          />

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("admin.search.placeholder_catalog", locale)}
              className="w-64 rounded-lg border border-line bg-white px-3 py-1.5 text-sm outline-none transition focus:border-brand focus:ring-2 focus:ring-brand"
            />
            <select
              value={status}
              onChange={(e) => { setStatus(e.target.value); setPage(1); }}
              className="rounded-lg border border-line bg-white px-3 py-1.5 text-sm text-ink/60 outline-none focus:border-brand"
            >
              <option value="">{t("admin.filter.all_statuses", locale)}</option>
              <option value="DRAFT">{statusText("DRAFT")}</option>
              <option value="COMPLETE">{statusText("COMPLETE")}</option>
              <option value="REVIEWED">{statusText("REVIEWED")}</option>
              <option value="PUBLISHED">{statusText("PUBLISHED")}</option>
              <option value="ARCHIVED">{statusText("ARCHIVED")}</option>
            </select>
            <select
              value={productType}
              onChange={(e) => { setProductType(e.target.value); setPage(1); }}
              className="rounded-lg border border-line bg-white px-3 py-1.5 text-sm text-ink/60 outline-none focus:border-brand"
            >
              <option value="">{t("admin.filter.all_types", locale)}</option>
              {(() => {
                const typeMap: Record<string, string> = { TOUR: "TOUR", TOUR_PACKAGE: "TOUR", HOTEL: "HOTEL", FLIGHT: "FLIGHT", FLIGHT_BOOKING: "FLIGHT", TRANSFER: "TRANSFER", INSURANCE: "INSURANCE", CRUISE: "CRUISE", EXCURSION: "EXCURSION", GUIDE: "GUIDE" };
                if (serviceTypeOptions.length === 0) return PRODUCT_TYPES.map((t) => <option key={t.code} value={t.code}>{t.title}</option>);
                const seen = new Set<string>();
                return serviceTypeOptions.filter((st) => typeMap[st.code] && !seen.has(typeMap[st.code]) && seen.add(typeMap[st.code])).map((st) => <option key={st.code} value={typeMap[st.code]}>{st.names?.[locale] ?? st.names?.ru ?? st.code}</option>);
              })()}
            </select>
            <div className="flex items-center gap-1">
              <span className="text-xs text-ink/60">{locale === "az" ? "Başlanğıc" : locale === "en" ? "From" : "С"}</span>
              <DateTextInput value={dateFrom} onChange={(v) => { setDateFrom(v); setPage(1); }} className="w-32 rounded-lg border border-line bg-white px-2 py-1.5 text-xs outline-none focus:border-brand" />
              <span className="text-xs text-ink/60">{locale === "az" ? "Son" : locale === "en" ? "To" : "По"}</span>
              <DateTextInput value={dateTo} onChange={(v) => { setDateTo(v); setPage(1); }} className="w-32 rounded-lg border border-line bg-white px-2 py-1.5 text-xs outline-none focus:border-brand" />
            </div>
            {activeFilters.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {activeFilters.map((f, i) => (
                  <span key={i} className="inline-flex items-center gap-1 rounded-full bg-brand/10 border border-brand/20 px-2.5 py-0.5 text-xs font-medium text-brand-dark">
                    {f}
                  </span>
                ))}
              </div>
            )}
            {busy && <span className="text-xs text-ink/60">{t("admin.table.loading", locale)}</span>}
            <TableExportButton
              exportUrl="/api/v1/catalog/products/export"
              extraParams={{
                ...(search ? { search } : {}),
                ...(status ? { status } : {}),
                ...(productType ? { type: productType } : {}),
                ...(dateFrom ? { dateFrom } : {}),
                ...(dateTo ? { dateTo } : {}),
                ...(unsold ? { unsold } : {}),
                ...(availability ? { availability } : {}),
              }}
            />
          </div>

          {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-600">{error}</div>}

          {/* Table */}
          <div className="overflow-hidden rounded-xl border border-line bg-white shadow-sm">
            <table className="w-full text-left text-sm" style={{ tableLayout: "fixed" }}>
              <colgroup>
                <col style={{ width: "12%" }} />
                <col style={{ width: "28%" }} />
                <col style={{ width: "12%" }} />
                <col style={{ width: "8%" }} />
                <col style={{ width: "14%" }} />
                <col style={{ width: "14%" }} />
                <col style={{ width: "12%" }} />
              </colgroup>
              <thead className="border-b border-line bg-panel text-xs uppercase tracking-wide text-ink/60">
                <tr>
                  <SortableHeader field="code" currentSort={sortState} onSort={handleSort}>{t("admin.table.col.code", locale)}</SortableHeader>
                  <SortableHeader field="name" currentSort={sortState} onSort={handleSort}>{t("admin.table.col.name", locale)}</SortableHeader>
                  <SortableHeader field="type" currentSort={sortState} onSort={handleSort}>{t("admin.table.col.type", locale)}</SortableHeader>
                  <th className="px-4 py-2.5 font-medium">{t("admin.table.col.tariffs", locale)}</th>
                  <SortableHeader field="status" currentSort={sortState} onSort={handleSort}>{t("admin.table.col.status", locale)}</SortableHeader>
                  <SortableHeader field="publishedAt" currentSort={sortState} onSort={handleSort}>{t("admin.table.col.published_at", locale)}</SortableHeader>
                  {unsold === "true" && <th className="px-4 py-2.5 font-medium text-brand">Заказы</th>}
                  {availability === "missing" && <th className="px-4 py-2.5 font-medium text-amber-600">Доступность</th>}
                </tr>
              </thead>
              <tbody>
                {(data?.items ?? []).map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => void openDetail(p.id)}
                    className={`cursor-pointer border-b border-line transition-colors hover:bg-brand/50 ${
                      selected?.id === p.id ? "bg-brand/60" : ""
                    }`}
                  >
                    <td className="px-4 py-2.5 font-mono text-xs text-brand">{p.code}</td>
                    <td className="px-4 py-2.5 font-medium text-ink">{p.title}</td>
                    <td className="px-4 py-2.5 text-ink/60">{productTypeText(p.type)}</td>
                    <td className="px-4 py-2.5 text-ink/60">{p.tariffs?.length ?? 0}</td>
                    <td className="px-4 py-2.5"><StatusBadge status={p.status} /></td>
                    <td className="px-4 py-2.5 text-xs text-ink/60">{p.publishedAt ? new Date(p.publishedAt).toLocaleDateString("ru-RU") : "—"}</td>
                    {unsold === "true" && <td className="px-4 py-2.5"><span className="inline-flex items-center rounded-full bg-green-50 border border-green-200 px-2 py-0.5 text-xs font-medium text-green-700">0 заказов</span></td>}
                    {availability === "missing" && <td className="px-4 py-2.5"><span className="inline-flex items-center rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-xs font-medium text-amber-700">Не настроена</span></td>}
                  </tr>
                ))}
                {(data?.items ?? []).length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-sm text-ink/60">
                      {t("admin.table.empty_catalog", locale)}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {data && data.total > 0 && (
              <Pagination
                page={page}
                pageSize={20}
                total={data.total}
                onPageChange={(p) => { setPage(p); setSelected(null); }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Side Panel: создание продукта (catalog.product.write) */}
      {showCreate && (
        <PanelFrame title="Создать продукт" subtitle="Каталог услуг Navitravel" onClose={() => setShowCreate(false)}>
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60">Тип *</label>
              <select
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value })}
                className="w-full rounded-lg border border-line px-3 py-2 outline-none focus:border-brand"
              >
                {PRODUCT_TYPES.map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60"> {tr("Название *", "Ad *", "Name *")}</label>
              <input
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full rounded-lg border border-line px-3 py-2 outline-none focus:border-brand"
                placeholder="Тур «Золотое кольцо»"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60">Slug (URL)</label>
              <input
                value={form.slug}
                onChange={(e) => setForm({ ...form, slug: e.target.value })}
                className="w-full rounded-lg border border-line px-3 py-2 outline-none focus:border-brand"
                placeholder="golden-ring-tour"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60"> {tr("Описание", "Təsvir", "Description")}</label>
              <textarea
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                rows={3}
                className="w-full resize-none rounded-lg border border-line px-3 py-2 outline-none focus:border-brand"
                placeholder="Краткое описание услуги…"
              />
            </div>

            {/* Примечание */}
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60">Примечание</label>
              <textarea
                value={initialNote}
                onChange={(e) => setInitialNote(e.target.value)}
                rows={3}
                maxLength={5000}
                aria-label="Примечание"
                className="w-full resize-none rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-brand"
                placeholder="Внутренняя заметка для сотрудников"
              />
              <div className="mt-1 text-right text-xs text-ink/60">
                {initialNote.length}/5000
              </div>
            </div>

            {/* Тарифы */}
            <TariffEditor value={tariffs} onChange={setTariffs} />

            <button
              onClick={() => void createProduct()}
              disabled={creating || !form.title.trim()}
              className="w-full rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-50"
            >
              {creating ? "Создание…" : "Создать продукт"}
            </button>

            <div className="rounded-lg border border-brand/15 bg-brand/10 px-3 py-2 text-xs leading-relaxed text-brand-dark">
              🔐 Требуется право <b>catalog.product.write</b> (матрица: ADMIN, MODERATOR). Публикация — отдельным шагом.
            </div>
        </PanelFrame>
      )}

      {/* Side Panel: детали продукта */}
      {!showCreate && selected && (
        <aside className="thin-scroll fade-in-up w-96 shrink-0 overflow-y-auto border-l border-line bg-white">
          <div className="flex items-start justify-between border-b border-line px-5 py-4">
            <div>
              <div className="font-mono text-xs text-brand">{selected.code}</div>
              <div className="text-lg font-bold text-ink">{selected.title}</div>
              <StatusBadge status={selected.status} />
            </div>
            <button onClick={() => setSelected(null)} className="rounded-md p-1 text-ink/60 hover:bg-panel">
              ✕
            </button>
          </div>

          {editing ? (
            <div className="space-y-4 p-5 text-sm">
              <div className="rounded-lg border border-brand/15 bg-brand/10 px-3 py-2 text-xs text-brand-dark">
                {tr("✏️ Редактирование: PATCH /products/:id — требуется право catalog.product.write", "✏️ Redaktə: PATCH /products/:id — catalog.product.write tələb olunur", "✏️ Editing: PATCH /products/:id — catalog.product.write permission required")}
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60">{tr("Название *", "Ad *", "Name *")}</label>
                <input
                  value={editForm.title}
                  onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                  className="w-full rounded-lg border border-line px-3 py-2 outline-none focus:border-brand"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-ink/60">{tr("Описание", "Təsvir", "Description")}</label>
                <textarea
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                  rows={3}
                  className="w-full resize-none rounded-lg border border-line px-3 py-2 outline-none focus:border-brand"
                />
              </div>
              <TariffEditor value={tariffs} onChange={setTariffs} />
              <div className="flex gap-2">
                <button
                  onClick={() => void saveEdit()}
                  disabled={busy || !editForm.title.trim()}
                  className="flex-1 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? tr("Сохранение…", "Saxlanılır…", "Saving…") : tr("💾 Сохранить", "💾 Saxla", "💾 Save")}
                </button>
                <button
                  onClick={() => setEditing(false)}
                  className="flex-1 rounded-lg border border-line px-3 py-2 text-xs font-medium text-ink/60 transition-colors hover:bg-panel"
                >
                  {tr("Отмена", "Ləğv et", "Cancel")}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-5 p-5 text-sm">
              {canWrite && (
                <button
                  onClick={openEdit}
                  className="w-full rounded-lg border border-line px-3 py-2 text-xs font-medium text-ink/60 transition-colors hover:border-brand/25 hover:text-brand"
                >
                   {tr("✏️ Редактировать", "✏️ Redaktə et", "✏️ Edit")}
                </button>
              )}
              {selected.status === "PUBLISHED" && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
                   {tr("✅ Опубликован — доступен для заказов", "✅ Dərc edilib — sifarişlər üçün əlçatandır", "✅ Published — available for orders")}
                </div>
              )}

              <div>
                <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink/60"> {tr("О продукте", "Məhsul haqqında", "About product")}</div>
                <p className="text-ink/60">{selected.description ?? tr("Без описания", "Təsvir yoxdur", "No description")}</p>
                <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-panel px-3 py-2">
                    <div className="text-ink/60"> {tr("Тип", "Növ", "Type")}</div>
                    <div className="font-medium text-ink">{productTypeText(selected.type)}</div>
                  </div>
                  <div className="rounded-lg bg-panel px-3 py-2">
                    <div className="text-ink/60"> {tr("Версия", "Versiya", "Version")}</div>
                    <div className="font-medium text-ink">v{selected.version}</div>
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink/60"> {tr("Тарифы", "Tariflər", "Tariffs")}</div>
                {(selected.tariffs ?? []).length === 0 && <div className="text-ink/60">{tr("Тарифы не заданы", "Tariflər təyin edilməyib", "No tariffs configured")}</div>}
                <div className="space-y-1.5">
                  {(selected.tariffs ?? []).map((t) => (
                    <div key={t.id} className="flex items-center justify-between rounded-lg border border-line px-3 py-2">
                      <span className="font-mono text-xs text-ink/60">{t.code}</span>
                      <span className="font-medium text-ink">
                        {formatPrice(t.price, t.currency, locale) ?? "—"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink/60"> {tr("История (audit)", "Tarixçə (audit)", "History (audit)")}</div>
                <div className="space-y-1.5">
                  {(selected.history ?? []).slice(0, 6).map((h) => (
                    <div key={h.id} className="rounded-lg bg-panel px-3 py-2 text-xs">
                      <div className="font-medium text-ink/60">
                        {h.action} {h.to && <span className="text-ink/60">→ {h.to}</span>}
                      </div>
                      <div className="text-ink/60">{h.comment}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex gap-2">
                {selected.status !== "PUBLISHED" && canPublish && (
                  <button
                    onClick={() => void publish(selected.id)}
                    className="flex-1 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-brand-dark"
                  >
                     {tr("✅ Опубликовать", "✅ Dərc et", "✅ Publish")}
                  </button>
                )}
                {selected.status === "PUBLISHED" && canPublish && (
                  <button
                    onClick={() => void archive(selected.id)}
                    className="flex-1 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-brand-dark"
                  >
                     {tr("🗄 В архив", "🗄 Arxivə", "🗄 Archive")}
                  </button>
                )}
                {!canPublish && !canWrite && (
                  <div className="w-full rounded-lg bg-panel px-3 py-2 text-center text-xs text-ink/60">
                    {tr("Изменение продукта недоступно для вашей роли", "Məhsulu dəyişmək rolunuz üçün mümkün deyil", "Product editing is unavailable for your role")}
                  </div>
                )}
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

function CatalogWithParams() {
  const sp = useSearchParams();
  return (
    <CatalogContent
      initialStatus={sp.get("status") ?? ""}
      initialUnsold={sp.get("unsold") ?? ""}
      initialAvailability={sp.get("availability") ?? ""}
      initialSortBy={sp.get("sortBy") ?? undefined}
      initialSortDirection={(sp.get("sortDirection") as SortDirection) ?? undefined}
    />
  );
}

export default function CatalogPage() {
  return (
    <Suspense fallback={<WorkspaceKpiPageSkeleton />}>
      <CatalogWithParams />
    </Suspense>
  );
}
