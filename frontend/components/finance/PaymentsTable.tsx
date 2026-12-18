"use client";

/**
 * MULTI/PARTIAL §7 — canonical payments table, единый контракт колонок:
 *   № | Дата | Сумма | Остаток | Форма оплаты | Статус | Кто принял
 *
 * Используется в трёх контекстах:
 *   - реестр /app/payments (серверная enrichment-строка + сортировка/фильтры);
 *   - Order detail (источник GET /orders/:id/financial-history);
 *   - Booking detail (тот же источник через linked Order, permission-tolerant).
 *
 * Код платежа, заказ и валюта НЕ вытесняют обязательные колонки — они
 * показываются внутри ячеек (№: ordinal + code-ссылка + ref заказа;
 * Сумма/Остаток: fmtMoney с валютой).
 *
 * buildPaymentsTableRows — клиентское зеркало серверной enrichment-логики
 * (payment.service list): хронологический № 1..N по заказу, накопленная
 * оплата Σ(CAPTURED, REFUNDED), remainingAfter = max(0, total − paid) на
 * момент строки, acceptedBy = первый PaymentHistory action='created'.
 */

import Link from "next/link";
import { useState } from "react";
import SortableHeader, { type SortState, type SortDirection } from "@/components/SortableHeader";
import StatusBadge from "@/components/StatusBadge";
import { OperationsEmptyState } from "@/components/OperationsCenterShell";
import { t, LOCALE_TAGS, type Locale } from "@/lib/i18n";
import { fmtDate } from "@/lib/temporal-display";
import { useCan } from "@/lib/use-can";
import { confirmPayment, cancelPayment } from "@/lib/payments";
import { financeCenterApi } from "@/lib/finance-center-api";

// ── Row model ───────────────────────────────────────────────────────────────

export interface PaymentsTableRow {
  id: string;
  /** Хронологический № платежа внутри заказа (1..N). */
  ordinal: number | null;
  code: string;
  referenceNumber?: string | null;
  createdAt: string;
  amount: string;
  currency: string | null;
  paymentMethod: string | null;
  status: string;
  acceptedBy: string | null;
  /** Остаток к оплате ПОСЛЕ этого платежа (total − Σ CAPTURED/REFUNDED). */
  remainingAfter: string | null;
  /** Клиентский платёж = приход, платёж поставщику = расход. */
  kind?: "CLIENT" | "SUPPLIER" | "SUPPLIER_REFUND" | "CLIENT_REFUND";
  /** Накопленный доход после строки (клиентские приходы − выплаты поставщикам). */
  incomeAfter?: string | null;
  /** Ссылка на карточку платежа (реестр). */
  paymentHref?: string | null;
  /** Контекст заказа (реестр): ссылка + подпись. */
  orderHref?: string | null;
  orderLabel?: string | null;
}

/** Минимальная форма платёжной строки financial-history (структурная). */
export interface PaymentsTableSourcePayment {
  id: string;
  code: string;
  status: string;
  amount: string;
  createdAt: string;
  currency?: string | null;
  referenceNumber?: string | null;
  paymentMethod?: string | null;
}

/** Минимальная форма события PaymentHistory (структурная). */
export interface PaymentsTableSourceEvent {
  paymentId: string;
  action: string;
  actorName?: string | null;
}

/** Целочисленные копейки — без FP-погрешностей. */
function toCents(value: string): number | null {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

/**
 * Клиентское зеркало серверной enrichment-логики §7 (см. шапку файла).
 * Данные НЕ пересчитывают серверные значения реестра — оно применяется
 * только там, где источник (financial-history) не отдаёт enrichment.
 */
export function buildPaymentsTableRows(opts: {
  payments: PaymentsTableSourcePayment[];
  history?: PaymentsTableSourceEvent[];
  orderTotal?: string | number | null;
}): PaymentsTableRow[] {
  const asc = [...opts.payments].sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (ta !== tb) return ta - tb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const createdActors = new Map<string, string | null>();
  for (const h of opts.history ?? []) {
    if (h.action === "created" && !createdActors.has(h.paymentId)) {
      createdActors.set(h.paymentId, h.actorName ?? null);
    }
  }

  const totalRaw = opts.orderTotal == null ? null : String(opts.orderTotal);
  const totalCents = totalRaw !== null && totalRaw !== "" ? toCents(totalRaw) : null;
  let paidCents = 0;
  let ordinal = 0;

  return asc.map((p) => {
    ordinal += 1;
    if (p.status === "CAPTURED" || p.status === "REFUNDED") {
      paidCents += toCents(p.amount) ?? 0;
    }
    let remainingAfter: string | null = null;
    if (totalCents !== null) {
      const rest = Math.max(0, totalCents - paidCents);
      remainingAfter = String(rest / 100);
    }
    return {
      id: p.id,
      ordinal,
      code: p.code,
      referenceNumber: p.referenceNumber ?? null,
      createdAt: p.createdAt,
      amount: p.amount,
      currency: p.currency ?? null,
      paymentMethod: p.paymentMethod ?? null,
      status: p.status,
      acceptedBy: createdActors.get(p.id) ?? null,
      remainingAfter,
    };
  });
}

// ── Cell helpers ────────────────────────────────────────────────────────────

function fmtMoney(amount: string | number | null | undefined, currency: string | null | undefined, locale: Locale): string {
  if (amount == null) return "—";
  const value = typeof amount === "string" ? Number(amount) : amount;
  if (!Number.isFinite(value)) return String(amount);
  return `${value.toLocaleString(LOCALE_TAGS[locale], { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency ?? ""}`.trim();
}

function statusLabel(code: string, locale: Locale): string {
  const key = `status.entity.${code}`;
  const localized = t(key, locale);
  return localized !== key ? localized : code.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Известные значения метода локализуемся, остальные — как пришло. */
function methodLabel(method: string | null, locale: Locale): string {
  if (!method) return "—";
  const key = `payments.create.method.${method.toLowerCase()}`;
  const localized = t(key, locale);
  return localized !== key ? localized : method;
}

// ── Table ───────────────────────────────────────────────────────────────────

interface PaymentsTableProps {
  rows: PaymentsTableRow[];
  locale: Locale;
  /** Пустое состояние (реестр передаёт translations; detail-страницы по умолчанию). */
  emptyMessage?: string;
  /** Реестр: состояние сортировки; null = не отсортировано. */
  sortState?: SortState | null;
  /** Реестр: обработчик сортировки; если не задан — заголовки статичные. */
  onSort?: (field: string, direction: SortDirection) => void;
  /** Реестр: slot фильтра в заголовке «Сумма» (фильтр по валюте). */
  amountHeaderExtra?: React.ReactNode;
  /** Реестр: slot фильтра в заголовке «Статус». */
  statusHeaderExtra?: React.ReactNode;
  /** confirm/cancel успешен — родитель перезагружает данные (реестр/Order/Booking). */
  onActionCompleted?: () => void;
  /** Finance registry: open edit modal for a client payment. */
  onEdit?: (row: PaymentsTableRow) => void;
  /** Combined client/supplier ledger with income column. */
  ledger?: boolean;
}

export default function PaymentsTable({
  rows,
  locale,
  emptyMessage,
  sortState,
  onSort,
  amountHeaderExtra,
  statusHeaderExtra,
  onActionCompleted,
  onEdit,
  ledger = false,
}: PaymentsTableProps) {
  // Статусные действия — только finance.payment.manage (ADMIN/FINANCE).
  const canManage = useCan("finance.payment.manage");
  const canManageSupplier = useCan("finance.supplier_payout.manage");
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ id: string; detail: string } | null>(null);

  const runAction = async (row: PaymentsTableRow, action: "confirm" | "cancel") => {
    setActionBusyId(row.id);
    setActionError(null);
    try {
      if (row.kind === "SUPPLIER" || row.kind === "SUPPLIER_REFUND") {
        await financeCenterApi.confirmSupplierPayment(row.code);
      } else if (action === "confirm") await confirmPayment(row.code);
      else await cancelPayment(row.code);
      onActionCompleted?.();
    } catch (e) {
      setActionError({ id: row.id, detail: (e as Error).message });
    } finally {
      setActionBusyId(null);
    }
  };

  const plainTh = (label: string, alignRight = false) => (
    <th className={`px-4 py-2.5 font-medium${alignRight ? " text-right" : ""}`}>{label}</th>
  );

  const dateTh = onSort ? (
    <SortableHeader field="createdAt" currentSort={sortState ?? null} onSort={onSort}>
      {t("payments.table.col_date", locale)}
    </SortableHeader>
  ) : (
    plainTh(t("payments.table.col_date", locale))
  );
  const amountTh = onSort ? (
    <SortableHeader field="amount" currentSort={sortState ?? null} onSort={onSort} alignRight filterSlot={amountHeaderExtra}>
      {t("payments.col.amount", locale)}
    </SortableHeader>
  ) : (
    plainTh(t("payments.col.amount", locale), true)
  );
  const statusTh = onSort ? (
    <SortableHeader field="status" currentSort={sortState ?? null} onSort={onSort} filterSlot={statusHeaderExtra}>
      {t("payments.col.status", locale)}
    </SortableHeader>
  ) : (
    plainTh(t("payments.col.status", locale))
  );

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm" style={{ tableLayout: "fixed" }} data-testid="payments-table">
        <colgroup>
          <col style={{ width: ledger ? "7%" : "8%" }} />
          <col style={{ width: ledger ? "12%" : "14%" }} />
          {ledger && <col style={{ width: "9%" }} />}
          <col style={{ width: ledger ? "14%" : "15%" }} />
          <col style={{ width: "15%" }} />
          {ledger && <col style={{ width: "15%" }} />}
          <col style={{ width: ledger ? "15%" : "19%" }} />
          {!ledger && <col style={{ width: "14%" }} />}
          <col style={{ width: "14%" }} />
        </colgroup>
        <thead className="border-b border-line bg-panel text-xs uppercase tracking-wide text-ink/60">
          <tr>
            <th className="px-4 py-2.5 font-medium">{t("payments.table.col_ordinal", locale)}</th>
            {dateTh}
            {ledger && <th className="px-4 py-2.5 font-medium">{locale === "az" ? "Növ" : locale === "en" ? "Type" : "Тип"}</th>}
            {amountTh}
            {plainTh(t("payments.col.remaining", locale), true)}
            {ledger ? plainTh("Доход", true) : plainTh(t("payments.table.col_method", locale))}
            {statusTh}
            {plainTh(t("payments.col.accepted_by", locale))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const codeLabel = row.referenceNumber ?? row.code;
            return (
              <tr key={row.id} className="border-b border-line transition-colors hover:bg-brand/30" data-testid="payments-table-row">
                <td className="px-4 py-2.5 align-top">
                  <div className="text-sm font-medium text-ink">{row.ordinal ?? "—"}</div>
                  <div className="truncate font-mono text-[10px] text-ink/60" title={row.code}>
                    {row.paymentHref ? (
                      <Link href={row.paymentHref} className="text-brand hover:underline">
                        {codeLabel}
                      </Link>
                    ) : (
                      codeLabel
                    )}
                  </div>
                  {row.orderHref && row.orderLabel && (
                    <div className="truncate font-mono text-[10px] text-ink/60">
                      <Link href={row.orderHref} className="text-brand hover:underline">
                        {row.orderLabel}
                      </Link>
                    </div>
                  )}
                </td>
                <td className="px-4 py-2.5 align-top text-xs text-ink/60">{fmtDate(row.createdAt, locale)}</td>
                {ledger && (
                  <td className="px-4 py-2.5 align-top text-xs">
                    <span className={row.kind === "SUPPLIER" || row.kind === "CLIENT_REFUND" ? "text-rose-600" : "text-emerald-700"}>
                      {row.kind === "SUPPLIER" || row.kind === "CLIENT_REFUND" ? "Расход" : "Приход"}
                    </span>
                  </td>
                )}
                <td className="px-4 py-2.5 text-right align-top font-medium text-ink">
                  {fmtMoney(row.amount, row.currency, locale)}
                </td>
                <td className="px-4 py-2.5 text-right align-top text-ink/60">
                  {row.remainingAfter != null ? fmtMoney(row.remainingAfter, row.currency, locale) : "—"}
                </td>
                {ledger ? (
                  <td className={`px-4 py-2.5 text-right align-top font-medium ${row.incomeAfter?.startsWith("-") ? "text-rose-600" : "text-emerald-700"}`}>
                    {row.incomeAfter != null ? fmtMoney(row.incomeAfter, "AZN", locale) : "—"}
                  </td>
                ) : (
                  <td className="px-4 py-2.5 align-top text-xs text-ink/60">{methodLabel(row.paymentMethod, locale)}</td>
                )}
                <td className="px-4 py-2.5 align-top">
                  <StatusBadge status={row.status} label={statusLabel(row.status, locale)} />
                  {(!ledger || row.kind === "CLIENT") && canManage && row.status === "PENDING" && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      <button
                        type="button"
                        data-testid="payment-confirm-button"
                        disabled={actionBusyId !== null}
                        onClick={() => void runAction(row, "confirm")}
                        className="rounded border border-emerald-600 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                      >
                        {t("payments.action.confirm", locale)}
                      </button>
                      <button
                        type="button"
                        data-testid="payment-cancel-button"
                        disabled={actionBusyId !== null}
                        onClick={() => void runAction(row, "cancel")}
                        className="rounded border border-line px-1.5 py-0.5 text-[10px] font-medium text-ink/60 hover:bg-panel disabled:opacity-50"
                      >
                        {t("payments.action.cancel", locale)}
                      </button>
                    </div>
                  )}
                  {(!ledger || row.kind === "CLIENT") && canManage && row.kind !== "SUPPLIER" && row.kind !== "SUPPLIER_REFUND" && onEdit && (row.status === "PENDING" || row.status === "CAPTURED") && (
                    <button type="button" onClick={() => onEdit(row)} className="mt-1.5 rounded border border-line px-1.5 py-0.5 text-[10px] font-medium text-ink/60 hover:bg-panel">{locale === "az" ? "Redaktə et" : locale === "en" ? "Edit" : "Редактировать"}</button>
                  )}
                  {(row.kind === "SUPPLIER" || row.kind === "SUPPLIER_REFUND") && canManageSupplier && row.status === "PENDING" && (
                    <div className="mt-1.5">
                      <button
                        type="button"
                        data-testid="supplier-payment-confirm-button"
                        disabled={actionBusyId !== null}
                        onClick={() => void runAction(row, "confirm")}
                        className="rounded border border-emerald-600 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                      >
                        Подтвердить оплату
                      </button>
                    </div>
                  )}
                  {actionError?.id === row.id && (
                    <div
                      className="mt-1 text-[10px] text-red-500"
                      data-testid="payment-action-error"
                      title={actionError.detail}
                    >
                      {t("payments.action.error", locale)}
                    </div>
                  )}
                </td>
                <td className="px-4 py-2.5 align-top text-xs text-ink/60">{row.acceptedBy ?? "—"}</td>
              </tr>
            );
          })}
          {rows.length === 0 && (
            <OperationsEmptyState colSpan={ledger ? 8 : 7} message={emptyMessage ?? t("payments.table.empty", locale)} />
          )}
        </tbody>
      </table>
    </div>
  );
}
