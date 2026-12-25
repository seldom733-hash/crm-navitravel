"use client";

/**
 * Payment Detail page — CANONICAL detail route for a single Payment record.
 *
 * Contract: ADR-OPS-001 (UI-C1.2 Operations Center reconciliation, §6/§21) —
 * canonical Payments detail is `/app/payments/[code]`; the historical
 * `/app/finance/payments/[id]` is a compatibility redirect kept for bookmarks.
 *
 * URL identifier: Payment business code (`PAY-*`) — unique, immutable.
 * Backend endpoint: GET /finance/payments/:code (lookup by business code).
 * Display identifier: `referenceNumber` (MKT-PAY-*) per the project-wide
 * commercial reference presentation contract (Pre-Step 3.12).
 */

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/api";
import PageHeader from "@/components/PageHeader";
import StatusBadge from "@/components/StatusBadge";
import { useLocale, t, formatPrice } from "@/lib/i18n";

interface PaymentDetail {
  id: string;
  code: string;
  referenceNumber: string;
  orderId: string;
  customerId: string | null;
  partnerId: string | null;
  amount: string;
  currency: string;
  status: string;
  paymentMethod: string | null;
  providerRef: string | null;
  paidAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
  version: number;
  createdAt: string;
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start gap-4 py-2">
      <span className="w-40 shrink-0 text-xs font-medium text-ink/60">{label}</span>
      <span className="text-sm text-ink">{value ?? "—"}</span>
    </div>
  );
}

export default function PaymentDetailPage() {
  const params = useParams();
  const locale = useLocale();
  const code = params.code as string; // route param is [code] = Payment business code

  const [payment, setPayment] = useState<PaymentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const detail = await api.get<PaymentDetail>(`/finance/payments/${code}`);
      setPayment(detail);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [code]);

  useEffect(() => {
    void load();
  }, [load]);

  const fmt = (v: string, cur?: string) => {
    const n = parseFloat(v);
    if (isNaN(n)) return v;
    if (cur) return formatPrice(n, cur, locale) ?? v;
    return n.toLocaleString(
      locale === "ru" ? "ru-RU" : locale === "az" ? "az-AZ" : "en-US",
      { minimumFractionDigits: 2, maximumFractionDigits: 2 },
    );
  };

  const fmtDate = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString(locale === "ru" ? "ru-RU" : locale === "az" ? "az-AZ" : "en-US") : "—";

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={payment?.referenceNumber ?? t("common.detail", locale)}
        breadcrumbs={[
          "Navitravel",
          t("finance.payments.title", locale) || "Платежи",
          payment?.code ?? "…",
        ]}
        actions={
          <Link
            href="/app/payments"
            className="rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-medium text-ink/60 hover:bg-panel"
          >
            {t("common.back", locale)}
          </Link>
        }
      />

      <div className="flex-1 overflow-y-auto p-6">
        {loading && (
          /* §SKELETON-PARITY: форма реального контента (:123-166) — hero-карточка
             суммы/статуса `rounded-xl border … p-6 shadow-sm` и карточка деталей
             с строками `divide-y`, `DetailRow` = `flex items-start gap-4 py-2`.
             Раньше были две короткие полоски вместо двух карточек. */
          <div role="status" aria-busy="true" className="space-y-6">
            <div className="flex items-center gap-6 rounded-xl border border-line bg-white p-6 shadow-sm">
              <div className="flex-1">
                <div className="h-7 w-40 animate-pulse rounded bg-panel" />
                <div className="mt-1 h-3 w-32 animate-pulse rounded bg-panel" />
              </div>
              <div className="h-6 w-24 animate-pulse rounded-full bg-panel" />
            </div>
            <div className="rounded-xl border border-line bg-white p-6 shadow-sm">
              <div className="mb-4 h-4 w-24 animate-pulse rounded bg-panel" />
              <div className="divide-y divide-line">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="flex items-start gap-4 py-2">
                    <div className="h-3 w-40 shrink-0 animate-pulse rounded bg-panel" />
                    <div className="h-4 w-32 animate-pulse rounded bg-panel" />
                  </div>
                ))}
              </div>
            </div>
            <span className="sr-only">{t("state.loading", locale)}</span>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">{error}</div>
        )}

        {payment && (
          <div className="space-y-6">
            {/* Status + Amount hero */}
            <div className="flex items-center gap-6 rounded-xl border border-line bg-white p-6 shadow-sm">
              <div className="flex-1">
                <div className="mb-1 text-2xl font-bold text-ink">
                  {fmt(payment.amount, payment.currency)}
                </div>
                <div className="text-xs text-ink/60">
                  {t("common.id", locale)}: {payment.referenceNumber}
                </div>
              </div>
              <StatusBadge status={payment.status} />
            </div>

            {/* Detail card */}
            <div className="rounded-xl border border-line bg-white p-6 shadow-sm">
              <h3 className="mb-4 text-sm font-semibold text-ink">
                {t("common.detail", locale)}
              </h3>
              <div className="divide-y divide-line">
                <DetailRow label={t("finance.col.code", locale) || "Код"} value={payment.referenceNumber} />
                <DetailRow label={t("finance.col.status", locale) || "Статус"} value={<StatusBadge status={payment.status} />} />
                <DetailRow label={t("finance.col.amount", locale) || "Сумма"} value={fmt(payment.amount, payment.currency)} />
                <DetailRow label={t("finance.col.currency", locale) || "Валюта"} value={payment.currency} />
                <DetailRow label={t("finance.col.date", locale) || "Дата"} value={fmtDate(payment.createdAt)} />
                {payment.paidAt && <DetailRow label={locale === "ru" ? "Оплачен" : locale === "az" ? "Ödənilib" : "Paid at"} value={fmtDate(payment.paidAt)} />}
                {payment.failedAt && <DetailRow label={locale === "ru" ? "Ошибка" : locale === "az" ? "Xəta" : "Failed at"} value={fmtDate(payment.failedAt)} />}
                {payment.cancelledAt && <DetailRow label={locale === "ru" ? "Отменён" : locale === "az" ? "Ləğv edilib" : "Cancelled at"} value={fmtDate(payment.cancelledAt)} />}
                <DetailRow
                  label={t("finance.col.order", locale) || "Заказ"}
                  value={
                    <Link
                      href={`/app/orders/${payment.orderId}`}
                      className="font-mono text-xs text-brand hover:text-ink hover:underline"
                    >
                      {payment.orderId.slice(0, 8)}…
                    </Link>
                  }
                />
                {payment.paymentMethod && <DetailRow label={locale === "ru" ? "Метод" : "Method"} value={payment.paymentMethod} />}
                {payment.providerRef && <DetailRow label="Provider Ref" value={payment.providerRef} />}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
