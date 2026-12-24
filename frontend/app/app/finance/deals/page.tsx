"use client";

import { countryName } from "@/lib/country-name";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import React from "react";
import Link from "next/link";
import { formatPrice, useLocale } from "@/lib/i18n";
import { dealText, dealStatus, dealFinancial, dealCancellationReason } from "@/lib/deals-i18n";
import { dealsApi, type DealList, type DealQuery, type DealRow } from "@/lib/deals-api";
import { api } from "@/lib/api";
import { useCurrentUser } from "@/lib/use-user";
import NotificationStrip from "@/components/NotificationStrip";
import DateTextInput from "@/components/forms/DateTextInput";


const label: Record<string, string> = {
  NEW: "Новая", CHECKING: "Проверка", SUPPLIER_TIMEOUT: "Поставщик не ответил", PRICE_CHANGED: "Цена изменилась",
  CUSTOMER_ACCEPTED: "Клиент подтвердил", CONFIRMED: "Подтверждён", CONVERTED: "Сконвертирован", REJECTED: "Отклонён",
  UNAVAILABLE: "Недоступно", EXPIRED: "Истёк", CUSTOMER_PAYMENT_TIMEOUT: "Клиент не оплатил вовремя",
  CANCELLED_BY_CUSTOMER: "Клиент отказался", IN_PROCESSING: "В работе", WAITING_FOR_DATA: "Ждём данные",
  READY_FOR_BOOKING: "Готова к брони", SENT_TO_BOOKING: "На бронировании", PARTIALLY_FULFILLED: "Частично исполнен",
  FULFILLED: "Завершён", READY_TO_CLOSE: "Готов к закрытию", CLOSED: "Закрыт", CANCELLED: "Отменён", CANCELLATION_REQUESTED: "Отмена запрошена", CANCELLATION_APPROVED: "Отмена согласована",
  PROBLEM: "Проблема", SUSPENDED: "Приостановлен", COMPLETED: "Завершён (бронь)", CANCELLED_CLOSED: "Отменён и закрыт",
};
function fmt(v: string | null | undefined, c = "AZN") { return formatPrice(v ?? "0", c, "ru") ?? v ?? "0"; }
function tone(s: string) { if (/CANCEL|REJECT|FAIL/.test(s)) return "border-rose-200 bg-rose-50 text-rose-700"; if (/PAID|CONFIRM|COMPLETED|FULFILLED/.test(s)) return "border-emerald-200 bg-emerald-50 text-emerald-700"; if (/PARTIAL|PENDING|SENT/.test(s)) return "border-amber-200 bg-amber-50 text-amber-700"; return "border-[#d9e6e1] bg-[#f2faf7] text-[#0f6b5f]"; }

export default function DealsPage() {
  const locale = useLocale();
  const [data, setData] = useState<DealList | null>(null);
  const [serviceTypes, setServiceTypes] = useState<Array<{ code: string; names?: Record<string, string> }>>([]);
  const [supplierOptions, setSupplierOptions] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [columns, setColumns] = useState({ customer: true, supplier: true, travelers: true, cost: true, currentIncome: true });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [periodOpen, setPeriodOpen] = useState(false);
  const searchParams = useSearchParams();
  const [query, setQuery] = useState({ search: "", stage: searchParams.get("stage") ?? "", status: searchParams.get("status") ?? "", statusGroup: searchParams.get("statusGroup") ?? "", marginRisk: searchParams.get("marginRisk") ?? "", cancellationReason: "", settlementStatus: "", scope: "", state: "", financialStatus: "", clientPayment: searchParams.get("clientPayment") ?? "", supplierPayment: "", serviceType: "", dateField: "createdAt", dateFrom: "", dateTo: "", supplierId: "", country: "", manager: "", sortBy: "createdAt", sortDirection: "desc" });
  useEffect(() => {
    const statusGroup = searchParams.get("statusGroup") ?? "";
    const clientPayment = searchParams.get("clientPayment") ?? "";
    const hasClientDebt = searchParams.get("hasClientDebt") ?? "";
    const marginRisk = searchParams.get("marginRisk") ?? "";
    const status = searchParams.get("status") ?? "";
    const stage = searchParams.get("stage") ?? "";
    if (!statusGroup && !clientPayment && !hasClientDebt && !marginRisk && !status && !stage) return;
    setQuery((q) => ({ ...q, statusGroup, clientPayment, hasClientDebt, marginRisk, status, stage }));
  }, [searchParams]);

  // CRM: a sales manager's registry opens on «Только мои»; «Все сделки» stays one click away.
  const currentUser = useCurrentUser();
  const [scopeDefaulted, setScopeDefaulted] = useState(false);
  useEffect(() => {
    if (scopeDefaulted || !currentUser) return;
    setScopeDefaulted(true);
    if (currentUser.role === "SALES_MANAGER" && !searchParams.get("scope")) setQuery((q) => ({ ...q, scope: "my" }));
  }, [currentUser, scopeDefaulted, searchParams]);
  const apiQuery = useMemo<DealQuery>(() => ({ ...query, page, pageSize }), [query, page, pageSize]);
  // Only the latest request may write state: a slow earlier response (e.g. before the «Только мои» default kicked in) must not overwrite a newer one.
  const loadSeq = useRef(0);
  const load = useCallback(async () => { const seq = ++loadSeq.current; setLoading(true); setError(""); try { const r = await dealsApi.list(apiQuery); if (seq === loadSeq.current) setData(r); } catch (e) { if (seq === loadSeq.current) setError((e as Error).message); } finally { if (seq === loadSeq.current) setLoading(false); } }, [apiQuery]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    api.get<Array<{ code: string; names?: Record<string, string> }>>("/hotel-directory/service-types")
      .then((rows) => setServiceTypes(Array.isArray(rows) ? rows : []))
      .catch(() => setServiceTypes([]));
  }, []);
  const setFilter = (patch: Partial<typeof query>) => { setPage(1); setQuery((q) => ({ ...q, ...patch })); };
  const sortBy = (key: string) => setFilter({ sortBy: key, sortDirection: query.sortBy === key && query.sortDirection === "asc" ? "desc" : "asc" });
  const dateOnly = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const displayDate = (value: string) => value ? new Date(`${value}T00:00:00`).toLocaleDateString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU") : "…";
  const applyRange = (dateFrom: string, dateTo: string) => { setFilter({ dateFrom, dateTo }); setPeriodOpen(false); };
  const applyPreset = (kind: "month" | "prevMonth" | "days30" | "year" | "all") => {
    const now = new Date();
    if (kind === "all") { applyRange("", ""); return; }
    if (kind === "year") { applyRange(`${now.getFullYear()}-01-01`, `${now.getFullYear()}-12-31`); return; }
    if (kind === "days30") { const from = new Date(now); from.setDate(from.getDate() - 29); applyRange(dateOnly(from), dateOnly(now)); return; }
    const month = kind === "prevMonth" ? new Date(now.getFullYear(), now.getMonth() - 1, 1) : new Date(now.getFullYear(), now.getMonth(), 1);
    applyRange(dateOnly(new Date(month.getFullYear(), month.getMonth(), 1)), dateOnly(new Date(month.getFullYear(), month.getMonth() + 1, 0)));
  };
  const periodLabel = query.dateFrom || query.dateTo ? `${query.dateFrom ? displayDate(query.dateFrom) : "…"} — ${query.dateTo ? displayDate(query.dateTo) : "…"}` : dealText(locale, "Весь период");


  const exportSelected = () => {
    const rows = (data?.items ?? []).filter((r) => selected.has(r.sequence));
    const head = ["№", "Заявка", "Заказ", "Бронь", "Стадия", "Клиент", "Услуга", "Поставщик", "Менеджер", "Сумма продажи", "Себестоимость", "Доход", "Валюта"];
    const body = rows.map((r) => [r.sequence, r.requestCode, r.orderCode ?? "", r.bookingCode ?? "", r.stageLabel, r.customerName ?? "", r.productTitle ?? "", r.supplierCode ?? "", r.manager ?? "", r.salesAmount, r.costAmount, r.expectedIncome, r.currency]);
    const csv = [head, ...body].map((row) => row.map((v) => '"' + String(v ?? "").replaceAll('"', '""') + '"').join(";")).join("\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "deals-selected-" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen bg-[#f6f4ef] font-sans">
      <div className="border-b border-[#e5e2da] bg-white px-4 py-3 lg:px-6">
        <div className="mb-1 text-[11px] text-[#98a2b3]">Navitravel / {dealText(locale, "Финансы")} / <span className="text-[#667085]">{dealText(locale, "Реестр сделок")}</span></div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2"><h1 className="font-sans text-[24px] font-semibold tracking-tight text-[#101828]">{dealText(locale, "Реестр сделок")}</h1><span className="grid h-5 w-5 place-items-center rounded-full border border-[#cfcabf] text-[10px] text-[#667085]">i</span></div>
          <div className="flex items-center gap-2"><div className="relative"><button type="button" onClick={() => setPeriodOpen((v) => !v)} className="rounded-lg border border-[#e5e2da] bg-white px-3 py-2 text-xs text-[#344054]">{periodLabel}</button>{periodOpen && <div className="absolute right-0 z-30 mt-1 w-[340px] rounded-xl border border-[#e5e2da] bg-white p-3 shadow-xl"><div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-[#667085]">{dealText(locale, "Период")}</div><div className="grid grid-cols-2 gap-2"><label className="text-[10px] text-[#98a2b3]">{dealText(locale, "С")}<DateTextInput value={query.dateFrom} onChange={(v) => setFilter({ dateFrom: v })} className="mt-1 w-full rounded-lg border border-[#e5e2da] px-2 py-1.5 text-[11px] text-[#344054]" /></label><label className="text-[10px] text-[#98a2b3]">{dealText(locale, "По")}<DateTextInput value={query.dateTo} onChange={(v) => setFilter({ dateTo: v })} className="mt-1 w-full rounded-lg border border-[#e5e2da] px-2 py-1.5 text-[11px] text-[#344054]" /></label></div><div className="mt-2 flex flex-wrap gap-1"><button type="button" onClick={() => applyPreset("month")} className="rounded-full border border-[#e5e2da] px-2 py-1 text-[10px]">{dealText(locale, "Этот месяц")}</button><button type="button" onClick={() => applyPreset("prevMonth")} className="rounded-full border border-[#e5e2da] px-2 py-1 text-[10px]">{dealText(locale, "Прошлый месяц")}</button><button type="button" onClick={() => applyPreset("days30")} className="rounded-full border border-[#e5e2da] px-2 py-1 text-[10px]">{dealText(locale, "30 дней")}</button><button type="button" onClick={() => applyPreset("year")} className="rounded-full border border-[#e5e2da] px-2 py-1 text-[10px]">{dealText(locale, "Этот год")}</button><button type="button" onClick={() => applyPreset("all")} className="rounded-full border border-[#e5e2da] px-2 py-1 text-[10px]">{dealText(locale, "Сбросить")}</button></div><button type="button" onClick={() => { setPeriodOpen(false); setPage(1); void load(); }} className="mt-3 w-full rounded-lg bg-[#0f6b5f] px-3 py-1.5 text-[11px] font-semibold text-white">{dealText(locale, "Применить")}</button></div>}</div><button type="button" onClick={async () => { const blob = await dealsApi.exportXlsx(query); const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = "deals.xlsx"; a.click(); URL.revokeObjectURL(url); }} className="rounded-lg border border-[#e5e2da] bg-white px-3 py-2 text-xs text-[#344054]">{dealText(locale, "Экспорт XLSX")}</button><div className="relative"><button type="button" onClick={() => setColumnsOpen((v) => !v)} className="rounded-lg bg-[#0f6b5f] px-3 py-2 text-xs font-semibold text-white">+ {dealText(locale, "Колонки")}</button>{columnsOpen && <div className="absolute right-0 z-30 mt-1 w-48 rounded-xl border border-[#e5e2da] bg-white p-2 shadow-xl">{([["customer", "Клиент"], ["supplier", "Поставщик"], ["travelers", "Туристы"], ["cost", "Себестоимость"], ["currentIncome", "Текущий доход"]] as const).map(([key, text]) => <label key={key} className="flex items-center gap-2 px-2 py-1.5 text-xs text-[#344054]"><input type="checkbox" checked={columns[key]} onChange={() => setColumns((c) => ({ ...c, [key]: !c[key] }))} />{text}</label>)}</div>}</div></div>
        </div>
        <p className="mt-1 text-xs text-[#667085]">{dealText(locale, "Единый реестр заявок, заказов и бронирований с оплатами, расчётами с поставщиками и доходностью.")}</p>
      </div>

      <div className="space-y-4 p-4 lg:p-6">
        <NotificationStrip scope="sales" />
        <div className="rounded-xl border border-[#e5e2da] bg-white p-3 shadow-sm">
          <div className="flex flex-wrap items-center gap-2"><div className="relative min-w-[320px] flex-1"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-ink/60">⌕</span><input value={query.search} onChange={(e) => setFilter({ search: e.target.value })} placeholder={dealText(locale, "Поиск по номеру/коду (заявка, заказ, бронь), ФИО клиента или телефону")} className="w-full rounded-lg border border-[#e5e2da] bg-[#fbfaf7] py-2 pl-9 pr-3 text-xs outline-none focus:border-[#0f6b5f]" /></div><span className="text-[10px] text-[#98a2b3]">{dealText(locale, "Например:")}</span>{["00000001", "mkt-ord-00000001", dealText(locale, "Алиев Эльвин"), "+994 50 123 45 67"].map((h) => <button key={h} type="button" onClick={() => setFilter({ search: h })} className="rounded-full border border-[#e5e2da] bg-[#fbfaf7] px-2 py-1 text-[10px] text-[#475467]">{h}</button>)}<button type="button" onClick={() => setFilter({ statusGroup: query.statusGroup === "cancelled" ? "" : "cancelled", status: "" })} className={`rounded-full border px-2 py-1 text-[10px] ${query.statusGroup === "cancelled" ? "border-rose-300 bg-rose-50 text-rose-700" : "border-[#e5e2da] bg-[#fbfaf7] text-[#475467]"}`}>{dealText(locale, "Только отмены")}</button></div>
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-[#f0eee8] pt-2">
            {currentUser?.role !== "SALES_MANAGER" && <>{[["", dealText(locale, "Все сделки")], ["my", dealText(locale, "Только мои")]].map(([value, label]) => <button key={value} type="button" onClick={() => setFilter({ scope: value })} className={`rounded-full border px-3 py-1 text-[10px] font-medium ${query.scope === value ? "border-[#0f6b5f] bg-[#eef8f3] text-[#0f6b5f]" : "border-[#e5e2da] bg-white text-[#475467]"}`}>{label}</button>)}</>}
            {currentUser?.role !== "SALES_MANAGER" && <span className="mx-1 h-4 w-px bg-[#e5e2da]" />}
            {[["", dealText(locale, "Все статусы")], ["open", dealText(locale, "Открытые")], ["closed", dealText(locale, "Закрытые")], ["cancelled", dealText(locale, "Отменённые")]].map(([value, label]) => <button key={value} type="button" onClick={() => setFilter({ state: value, statusGroup: "" })} className={`rounded-full border px-3 py-1 text-[10px] font-medium ${query.state === value ? "border-[#0f6b5f] bg-[#eef8f3] text-[#0f6b5f]" : "border-[#e5e2da] bg-white text-[#475467]"}`}>{label}</button>)}
          </div>
          <div className="mt-2 grid gap-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9">
            <Sel label="Страна" value={query.country} onChange={(v) => setFilter({ country: v })}><option value="">{dealText(locale, "Все страны")}</option>{(data?.facets.countries ?? []).map((c) => <option key={c} value={c}>{c}</option>)}</Sel>
            <Sel label="Поставщик" value={query.supplierId} onChange={(v) => setFilter({ supplierId: v })}><option value="">{dealText(locale, "Все поставщики")}</option>{(supplierOptions.length > 0 ? supplierOptions.map((s) => ({ value: s.id, label: s.name })) : (data?.facets.suppliers ?? [])).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Sel>
            <Sel label="Менеджер" value={query.manager} onChange={(v) => setFilter({ manager: v })}><option value="">{dealText(locale, "Все менеджеры")}</option>{(data?.facets.managers ?? []).map((m) => <option key={m} value={m}>{m}</option>)}</Sel>
            <Sel label="Стадия" value={query.stage} onChange={(v) => setFilter({ stage: v })}><option value="">{dealText(locale, "Все стадии")}</option><option value="REQUEST">{dealText(locale, "Заявка")}</option><option value="ORDER">{dealText(locale, "Заказ")}</option><option value="BOOKING">{dealText(locale, "Бронь")}</option></Sel>
            <Sel label="Статус сделки" value={query.status} onChange={(v) => setFilter({ status: v })}><option value="">{dealText(locale, "Все статусы")}</option>{Object.keys(label).filter((s) => s !== "CONVERTED").map((s) => <option key={s} value={s}>{dealStatus(locale, s)}</option>)}</Sel><Sel label="Причина отмены" value={query.cancellationReason} onChange={(v) => setFilter({ cancellationReason: v })}><option value="">{dealText(locale, "Все причины")}</option><option value="CUSTOMER_FAULT">{dealText(locale, "Вина туриста")}</option><option value="SUPPLIER_FAULT">{dealText(locale, "Вина поставщика")}</option><option value="NAVITRAVEL_FAULT">{dealText(locale, "Вина Navitravel")}</option><option value="FORCE_MAJEURE">{dealText(locale, "Форс-мажор")}</option><option value="MUTUAL_AGREEMENT">{dealText(locale, "Взаимное соглашение")}</option></Sel>
            <Sel label="Услуга" value={query.serviceType} onChange={(v) => setFilter({ serviceType: v })}><option value="">{dealText(locale, "Все услуги")}</option>{serviceTypes.map((st) => <option key={st.code} value={st.code === "TOUR" ? "TOUR_PACKAGE" : st.code}>{st.names?.[locale] ?? st.names?.ru ?? st.code}</option>)}</Sel><Sel label="Оплата клиента" value={query.clientPayment} onChange={(v) => setFilter({ clientPayment: v })}><option value="">{dealText(locale, "Все")}</option><option value="UNPAID">{dealText(locale, "Не оплачено")}</option><option value="PARTIALLY_PAID">{dealText(locale, "Частично")}</option><option value="PAID">{dealText(locale, "Оплачено")}</option><option value="OVERPAID">{dealText(locale, "Переплата")}</option></Sel>
            <Sel label="Оплата поставщику" value={query.supplierPayment} onChange={(v) => setFilter({ supplierPayment: v })}><option value="">{dealText(locale, "Все")}</option><option value="UNPAID">{dealText(locale, "Не оплачено")}</option><option value="PARTIALLY_PAID">{dealText(locale, "Частично")}</option><option value="PAID">{dealText(locale, "Оплачено")}</option><option value="OVERPAID">{dealText(locale, "Переплата")}</option></Sel>

          </div>
        </div>

        {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}
        {selected.size > 0 && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#d9e6e1] bg-[#f2faf7] px-3 py-2 text-xs text-[#344054]"><span className="font-semibold">{dealText(locale, "Выбрано:")} {selected.size}</span><button type="button" onClick={exportSelected} className="rounded-lg bg-[#0f6b5f] px-3 py-1.5 text-[11px] font-semibold text-white">{dealText(locale, "Экспорт выбранных")}</button><button type="button" onClick={() => setSelected(new Set())} className="rounded-lg border border-[#e5e2da] bg-white px-3 py-1.5 text-[11px]">{dealText(locale, "Снять выбор")}</button></div>}

        <div className="overflow-hidden rounded-xl border border-[#e5e2da] bg-white shadow-sm">
          <div className="overflow-x-auto"><table className="w-full min-w-[1380px] text-left text-xs">
            <thead className="border-b border-[#e5e2da] bg-[#fbfaf7] text-[10px] uppercase tracking-wide text-[#667085]"><tr><th className="px-2 py-3"><input type="checkbox" checked={Boolean(data?.items.length) && data!.items.every((r) => selected.has(r.sequence))} onChange={() => setSelected(Boolean(data?.items.length) && data!.items.every((r) => selected.has(r.sequence)) ? new Set() : new Set(data?.items.map((r) => r.sequence) ?? []))} /></th><SortTh text="№" sortKey="sequence" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} /><SortTh text="Коды" sortKey="requestCode" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} /><SortTh text="Стадия" sortKey="stage" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} /><SortTh text="Статус" sortKey="status" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} /><SortTh text="Дата создания заявки" sortKey="createdAt" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} /><SortTh text="Менеджер" sortKey="manager" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} />{columns.customer && <SortTh text="Клиент" sortKey="customerName" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} />}<SortTh text="Услуга" sortKey="productTitle" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} />{columns.supplier && <SortTh text="Поставщик" sortKey="supplierCode" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} />}{columns.travelers && <SortTh text="Туристы" sortKey="travelerCount" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} />}<SortTh text="Сумма продажи" sortKey="salesAmount" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} right />{columns.cost && <SortTh text="Себестоимость" sortKey="costAmount" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} right />}<SortTh text="Оплата клиента" sortKey="clientReceived" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} right /><SortTh text="Оплата поставщику" sortKey="supplierPaid" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} right /><SortTh text="Ожидаемый доход" sortKey="expectedIncome" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} right />{columns.currentIncome && <SortTh text="Текущий доход" sortKey="currentIncome" by={query.sortBy} direction={query.sortDirection} onSort={sortBy} right />}</tr></thead>
            <tbody>
              {loading && <tr><td colSpan={16} className="px-3 py-12 text-center text-[#98a2b3]">{dealText(locale, "Загрузка реестра…")}</td></tr>}
              {!loading && data?.items.length === 0 && <tr><td colSpan={16} className="px-3 py-12 text-center text-[#98a2b3]">{dealText(locale, "Сделки не найдены")}</td></tr>}
              {data?.items.map((row) => <Row key={row.sequence} row={row} open={expanded === row.sequence} toggle={() => setExpanded(expanded === row.sequence ? null : row.sequence)} columns={columns} checked={selected.has(row.sequence)} onCheck={() => setSelected((s) => { const n = new Set(s); n.has(row.sequence) ? n.delete(row.sequence) : n.add(row.sequence); return n; })} />)}
            </tbody>
          </table></div>
          <div className="flex items-center justify-between border-t border-[#e5e2da] px-3 py-3 text-xs text-[#667085]"><span>{dealText(locale, "Показано:")} {data ? (data.page - 1) * data.pageSize + 1 : 0}–{data ? Math.min(data.page * data.pageSize, data.total) : 0} {dealText(locale, "из")} {data?.total ?? 0}</span><div className="flex items-center gap-2"><select value={pageSize} onChange={(e) => { setPage(1); setPageSize(Number(e.target.value)); }} className="rounded-lg border border-[#e5e2da] px-2 py-1"><option value={5}>5</option><option value={10}>10</option><option value={20}>20</option><option value={50}>50</option></select><button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded border border-[#e5e2da] px-2 py-1 disabled:opacity-40">‹</button><span className="rounded bg-[#0f6b5f] px-2 py-1 text-white">{page}</span><button type="button" disabled={!data?.hasMore} onClick={() => setPage(page + 1)} className="rounded border border-[#e5e2da] px-2 py-1 disabled:opacity-40">›</button></div></div>
        </div>
      </div>

    </div>
  );
}

function Sel({ label, value, onChange, children }: { label: string; value?: string; onChange?: (v: string) => void; children: React.ReactNode }) {
  const locale = useLocale();
  const localized = React.Children.map(children, (child) => {
    if (React.isValidElement(child) && typeof (child.props as { children?: unknown }).children === "string") {
      return React.cloneElement(child as React.ReactElement<any>, {
        children: dealText(locale, (child.props as { children: string }).children),
      });
    }
    return child;
  });
  return <label className="block min-w-0"><span className="mb-0.5 block truncate text-[9px] uppercase tracking-wide text-[#98a2b3]">{dealText(locale, label)}</span><select value={value ?? ""} onChange={(e) => onChange?.(e.target.value)} className="w-full rounded-lg border border-[#e5e2da] bg-white px-2 py-1.5 text-[11px]">{localized}</select></label>;
}

function SortTh({ text, sortKey, by, direction, onSort, right }: { text: string; sortKey: string; by: string; direction: string; onSort: (key: string) => void; right?: boolean }) {
  const locale = useLocale();
  const active = by === sortKey;
  return <th className={`px-2 py-3 ${right ? "text-right" : ""}`}><button type="button" onClick={() => onSort(sortKey)} className={`inline-flex items-center gap-1 uppercase tracking-wide ${active ? "text-[#0f6b5f]" : "hover:text-[#344054]"}`}>{dealText(locale, text)}<span className="text-[9px]">{active ? direction === "asc" ? "▲" : "▼" : "↕"}</span></button></th>;
}

function Row({ row, open, toggle, columns, checked, onCheck }: { row: DealRow; open: boolean; toggle: () => void; columns: { customer: boolean; supplier: boolean; travelers: boolean; cost: boolean; currentIncome: boolean }; checked: boolean; onCheck: () => void }) {
  const locale = useLocale();
  const daysToService = row.trip.dateFrom ? Math.ceil((new Date(row.trip.dateFrom).getTime() - Date.now()) / 86_400_000) : null;
  const clientRefundDue = row.isCancelledDeal ? Math.max(0, Number(row.clientReceived) - Number(row.clientRefunded) - Number(row.clientPenalty)) : 0;
  const servicePaymentRisk = daysToService != null && daysToService >= 0 && daysToService <= 7 && (Number(row.clientDebt) > 0 || Number(row.supplierDebt) > 0 || clientRefundDue > 0);
  const multi = (row.services?.length ?? 0) > 1;
  return <><tr className={`border-b border-[#f0eee8] align-top hover:bg-[#fbfaf7] ${open ? "bg-[#fbfaf7]" : ""}`}><td className="px-2 py-3"><input type="checkbox" checked={checked} onChange={onCheck} /><button type="button" onClick={toggle} className="ml-1 text-[#98a2b3]">{open ? "▾" : "›"}</button></td><td className="px-2 py-3"><Link href={`/app/finance/deals/${row.sequence}`} className="font-mono text-[13px] font-semibold text-[#0f6b5f]">{row.sequence}</Link></td><td className="whitespace-nowrap px-2 py-3 font-mono text-[9px] leading-4 text-[#667085]"><div>REQ {row.requestCode}</div><div>ORD {row.orderCode ?? "—"}</div><div>BKG {row.bookingCode ?? "—"}</div></td><td className="px-2 py-3"><span className="rounded-full border border-[#d9e6e1] bg-[#f2faf7] px-2 py-0.5 text-[10px] text-[#0f6b5f]">{dealText(locale, row.stageLabel)}</span>{servicePaymentRisk && <span className="ml-1 text-[11px] text-rose-600" title={dealText(locale, "До начала услуги меньше 7 дней, платежи не завершены")}>⚠</span>}</td><td className="whitespace-nowrap px-2 py-3 text-[10px]"><span className="rounded-full border border-[#e5e2da] bg-[#fbfaf7] px-2 py-0.5 text-[10px] text-[#344054]">{dealStatus(locale, row.status)}</span></td><td className="whitespace-nowrap px-2 py-3 text-[10px] text-[#475467]"><div>{new Date(row.createdAt).toLocaleDateString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU")}</div><div className="text-[9px] text-[#98a2b3]">{new Date(row.createdAt).toLocaleTimeString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU", { hour: "2-digit", minute: "2-digit" })}</div></td><td className="whitespace-nowrap px-2 py-3 text-[10px] text-[#475467]">{row.manager ?? "—"}</td>{columns.customer && <td className="px-2 py-3"><div className="font-medium text-[#101828]">{row.customerName}</div><div className="text-[10px] text-[#98a2b3]">{row.customerPhone ?? "—"}</div></td>}<td className="max-w-[240px] px-2 py-3"><div className="truncate font-medium text-[#101828]">{row.productTitle}</div><div className="text-[10px] text-[#98a2b3]">{row.productType ?? "—"} · {countryName(row.trip.country, locale)}{row.trip.dateFrom ? ` · ${new Date(row.trip.dateFrom).toLocaleDateString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU")}${row.productType === "FLIGHT" || !row.trip.dateTo ? "" : ` — ${new Date(row.trip.dateTo).toLocaleDateString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU")}`}` : ""}{row.cancellationReason ? ` · ${dealCancellationReason(locale, row.cancellationReason)}` : ""}{row.settlementStatus ? ` · ${dealFinancial(locale, row.settlementStatus)}` : ""}</div></td>{columns.supplier && <td className="px-2 py-3 text-[#475467]">{row.supplierName ?? row.supplierCode ?? "—"}</td>}{columns.travelers && <td className="px-2 py-3 text-[#475467]">{row.travelerCount ?? "—"} {dealText(locale, "чел.")}</td>}<td className="px-2 py-3 text-right font-mono">{fmt(row.salesAmount, row.currency)}</td>{columns.cost && <td className="px-2 py-3 text-right font-mono">{fmt(row.costAmount, row.currency)}</td>}<td className="px-2 py-3 text-right font-mono"><div className="text-emerald-700">{fmt(row.clientReceived, row.currency)}</div><div className="text-[10px] text-amber-600">{dealText(locale, "долг")} {fmt(row.clientDebt, row.currency)}</div></td><td className="px-2 py-3 text-right font-mono"><div>{fmt(row.supplierPaid, row.currency)}</div><div className="text-[10px] text-orange-600">{dealText(locale, "остаток")} {fmt(row.supplierDebt, row.currency)}</div></td><td className="px-2 py-3 text-right font-mono text-emerald-700">{fmt(row.expectedIncome, row.currency)}</td>{columns.currentIncome && <td className="px-2 py-3 text-right font-mono text-teal-700">{fmt(row.currentIncome, row.currency)}</td>}</tr>{open && <tr className="border-b border-[#d9e6e1] bg-[#fbfaf7]"><td colSpan={16} className="px-4 py-3"><div className="grid gap-4 text-xs md:grid-cols-3 xl:grid-cols-5"><Cell title={dealText(locale, "Идентификация")} rows={[["Заявка", row.requestCode], ["Заказ", row.orderCode ?? "—"], ["Бронь", row.bookingCode ?? "—"], ["Менеджер", row.manager ?? "—"]]} /><Cell title={dealText(locale, "Клиент")} rows={[["Клиент", row.customerName], ["Телефон", row.customerPhone ?? "—"], ["Email", row.customerEmail ?? "—"]]} /><Cell title={dealText(locale, "Поездка")} rows={[["Страна", countryName(row.trip.country, locale)], ["Даты", row.trip.dateFrom ? `${new Date(row.trip.dateFrom).toLocaleDateString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU")} — ${row.trip.dateTo ? new Date(row.trip.dateTo).toLocaleDateString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU") : "—"}` : "—"], ["Туристы", `${row.travelerCount ?? "—"} ${dealText(locale, "чел.")}`], ["Поставщик", row.supplierName ?? row.supplierCode ?? "—"]]} /><Cell title={dealText(locale, "Деньги")} rows={[["Сумма продажи", fmt(row.salesAmount, row.currency)], ["Цена поставщика", fmt(row.costAmount, row.currency)], ["Оплачено клиентом", fmt(row.clientReceived, row.currency)], ["Оплачено поставщику", fmt(row.supplierPaid, row.currency)], ["Возвращено клиенту", fmt(row.clientRefunded, row.currency)]]} /><div className="rounded-xl border border-[#cfe5dc] bg-[#eef8f3] p-3"><div className="text-[10px] uppercase text-[#667085]">{dealText(locale, "Результат")}</div><div className="mt-1 flex justify-between"><span>{dealText(locale, "Ожидаемый доход")}</span><span className="font-mono font-semibold text-emerald-700">{fmt(row.expectedIncome, row.currency)}</span></div><div className="flex justify-between"><span>{dealText(locale, "Текущий доход")}</span><span className="font-mono font-semibold">{fmt(row.currentIncome, row.currency)}</span></div><Link href={`/app/finance/deals/${row.sequence}`} className="mt-3 inline-block text-[11px] font-semibold text-[#0f6b5f]">{dealText(locale, "Открыть карточку сделки →")}</Link></div></div><div className="mt-3 overflow-x-auto rounded-lg border border-[#e5e2da] bg-white"><table className="w-full min-w-[760px] text-left text-[11px]"><thead className="bg-panel text-[9px] uppercase tracking-wide text-[#667085]"><tr><th className="px-2 py-2">{dealText(locale, "Услуга")}</th><th className="px-2 py-2">{dealText(locale, "Поставщик")}</th><th className="px-2 py-2">{dealText(locale, "Начало")}</th><th className="px-2 py-2">{dealText(locale, "Конец")}</th><th className="px-2 py-2 text-right">{dealText(locale, "Себестоимость")}</th>{!multi && <><th className="px-2 py-2 text-right">{dealText(locale, "Цена продажи")}</th><th className="px-2 py-2 text-right">{dealText(locale, "Доход")}</th></>}</tr></thead><tbody>{(row.services ?? []).map((s) => <tr key={s.id} className="border-t border-[#f0eee8]"><td className="px-2 py-2 font-medium">{s.type} · {s.title}</td><td className="px-2 py-2">{s.supplierName ?? "—"}</td><td className="px-2 py-2">{s.dateFrom ? new Date(s.dateFrom).toLocaleDateString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU") : "—"}</td><td className="px-2 py-2">{s.dateTo ? new Date(s.dateTo).toLocaleDateString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU") : "—"}</td><td className="px-2 py-2 text-right font-mono">{fmt(s.cost, row.currency)}</td>{!multi && <><td className="px-2 py-2 text-right font-mono">{fmt(s.clientPrice, row.currency)}</td><td className="px-2 py-2 text-right font-mono text-emerald-700">{fmt(s.income, row.currency)}</td></>}</tr>)}</tbody></table></div>{Boolean(row.bookings?.length) && <div className="mt-3 overflow-x-auto rounded-lg border border-[#e5e2da] bg-white"><div className="border-b border-[#f0eee8] px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-[#667085]">{dealText(locale, "Брони по услугам")}</div><table className="w-full min-w-[560px] text-left text-[11px]"><thead className="bg-panel text-[9px] uppercase tracking-wide text-[#667085]"><tr><th className="px-2 py-2">{dealText(locale, "Бронь")}</th><th className="px-2 py-2">{dealText(locale, "Статус брони")}</th><th className="px-2 py-2">{dealText(locale, "Дата завершения")}</th></tr></thead><tbody>{(row.bookings ?? []).map((b) => <tr key={b.id} className="border-t border-[#f0eee8]"><td className="px-2 py-2 font-mono">{b.code}</td><td className="px-2 py-2">{dealStatus(locale, b.status)}</td><td className="px-2 py-2">{b.completedAt ? new Date(b.completedAt).toLocaleDateString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU") : "—"}</td></tr>)}</tbody></table></div>}</td></tr>}</>;
}
function Cell({ title, rows }: { title: string; rows: string[][] }) { return <div><div className="mb-1 text-[10px] uppercase tracking-wide text-[#98a2b3]">{title}</div>{rows.map(([l, v]) => <div key={l} className="flex justify-between border-b border-[#f0eee8] py-1"><span className="text-[#98a2b3]">{l}</span><span className="text-right font-medium text-[#344054]">{v}</span></div>)}</div>; }