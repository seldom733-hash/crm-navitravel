"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { useLocale, type Locale } from "@/lib/i18n";
import { saReconciliationKind } from "@/lib/sales-analytics-i18n";

/**
 * Decision Center — the action-first home of a manager or director.
 *
 * Layout (top → bottom):
 *  1. Header with the period switch (URL-synced `?preset=`).
 *  2. KPI strip: 5 headline numbers with change vs the previous period
 *     and a small daily trend line.
 *  3. "Needs a decision" — ONE ranked list that merges every signal
 *     (overdue, approvals, bookings, margin risks, data variances). Rows with
 *     zero are hidden; each row opens the filtered registry behind it.
 *  4. Side column: money on deals, period funnel, decision log.
 *
 * Every block loads independently (Promise.allSettled), so one failing API
 * never blanks the whole screen.
 */

// ── Types of the three backend payloads (only the fields used here) ─────────

type Kpi = { value: number; previous?: number; pct?: number | null };
type DashboardPayload = {
  period?: { start: string; end: string; comparison?: { start: string; end: string } };
  kpis?: Record<string, Kpi | undefined>;
  series?: Array<{ date: string; salesAmount: number; requests: number }>;
  reconciliation?: { issues?: Array<{ orderCode: string; kind: string; amount: number }> };
};
type FinanceKpi = Record<string, string | number | undefined> & { currency?: string };
type MarginItem = { sequence: string; customerName?: string | null; manager?: string | null; grossMargin?: string | number };
type DecisionContext = {
  approvals?: { pending?: number };
  combinedBookings?: { cancelled?: number };
  bottlenecks?: Partial<Record<
    "noFirstResponse" | "overdueRequests" | "waitingCustomer" | "waitingSupplier" | "awaitingConfirmation" | "readyForBooking" | "problemBookings",
    number
  >>;
  margin?: {
    negativeCount?: number;
    lowMarginCount?: number;
    missingCostCount?: number;
    negativeAmount?: string | number;
    negativeItems?: MarginItem[];
    lowMarginItems?: MarginItem[];
    missingCostItems?: MarginItem[];
  };
  recentDecisions?: Array<{ id: string; action: string; resource?: string | null; username?: string | null; createdAt: string }>;
};

type Block<T> = { data: T | null; error: string | null };

// ── Copy ────────────────────────────────────────────────────────────────────

const PRESETS = ["TODAY", "CURRENT_WEEK", "CURRENT_MONTH", "CURRENT_QUARTER", "CURRENT_YEAR"] as const;
type Preset = (typeof PRESETS)[number];
const DEFAULT_PRESET: Preset = "CURRENT_MONTH";
const TIMEZONE = "Asia/Baku";

const COPY = {
  ru: {
    title: "Центр принятия решений",
    subtitle: "Что требует вашего решения сейчас",
    presets: { TODAY: "Сегодня", CURRENT_WEEK: "Неделя", CURRENT_MONTH: "Месяц", CURRENT_QUARTER: "Квартал", CURRENT_YEAR: "Год" },
    analytics: "Аналитика продаж",
    vsPrev: "к прошлому периоду",
    noPrev: "без сравнения",
    kpi: {
      sales: "Продажи",
      received: "Получено от клиентов",
      profit: "Валовая прибыль",
      clientDebt: "Долг клиентов",
      supplierDebt: "Долг поставщикам",
      margin: "маржа",
      openDebt: "Открыть сделки с долгом",
    },
    queue: "Требует решения",
    queueHint: "Сначала — самое срочное и дорогое. Нажмите строку, чтобы открыть список.",
    allClear: "Всё под контролем",
    allClearHint: "Сейчас нет сигналов, которые требуют решения.",
    open: "Открыть",
    severity: { critical: "Критично", warning: "Внимание", info: "Ожидание" },
    signals: {
      overdue: ["Просроченные заявки", "Срок ответа клиенту истёк"],
      noFirstResponse: ["Заявки без первого ответа", "Клиенту ещё никто не ответил"],
      approvals: ["Ожидают согласования", "Отмены и возвраты ждут решения руководителя"],
      problemBookings: ["Проблемные брони", "Поставщик сообщил о проблеме"],
      negativeMargin: ["Сделки с отрицательной маржой", "Себестоимость выше цены продажи"],
      reconciliation: ["Расхождения в деньгах", "Платежи не сходятся с суммой заказа"],
      readyForBooking: ["Готовы к брони, но не отправлены", "Заказ подтверждён — бронь ещё не ушла поставщику"],
      awaitingConfirmation: ["Брони без подтверждения", "Ждём подтверждения от поставщика"],
      lowMargin: ["Маржа ниже 5%", "Сделки на грани убытка"],
      missingCost: ["Нет себестоимости", "Невозможно посчитать прибыль"],
      waitingCustomer: ["Ждут ответа клиента", "Предложение отправлено, клиент молчит"],
      waitingSupplier: ["Ждут ответа поставщика", "Запрос цены или наличия у поставщика"],
    },
    money: "Деньги по сделкам",
    moneyRows: { received: "Получено от клиентов", refunded: "Возвращено клиентам", paid: "Оплачено поставщикам", accumulated: "Остаётся у компании" },
    funnel: "Воронка периода",
    funnelRows: { requests: "Заявки", orders: "Заказы", bookings: "Подтверждённые брони", closed: "Закрытые сделки" },
    cancellations: "Отмены",
    cancelRows: { requests: "заявки", orders: "заказы", bookings: "брони" },
    journal: "Журнал решений",
    journalEmpty: "Решений за период пока нет",
    actions: {
      requestCancellation: "Запрошена отмена",
      approveCancellation: "Отмена согласована",
      rejectCancellation: "Отмена отклонена",
      cancel: "Отменено",
      close: "Сделка закрыта",
      refund: "Оформлен возврат",
    } as Record<string, string>,
    resources: { request: "заявка", order: "заказ", booking: "бронь" } as Record<string, string>,
    blockError: "Не удалось загрузить данные блока.",
    retry: "Повторить",
    ago: { now: "только что", min: "мин назад", hour: "ч назад", day: "дн назад" },
  },
  az: {
    title: "Qərar Mərkəzi",
    subtitle: "İndi qərarınızı tələb edənlər",
    presets: { TODAY: "Bu gün", CURRENT_WEEK: "Həftə", CURRENT_MONTH: "Ay", CURRENT_QUARTER: "Rüb", CURRENT_YEAR: "İl" },
    analytics: "Satış analitikası",
    vsPrev: "əvvəlki dövrə nisbətən",
    noPrev: "müqayisəsiz",
    kpi: {
      sales: "Satışlar",
      received: "Müştərilərdən alınıb",
      profit: "Ümumi mənfəət",
      clientDebt: "Müştəri borcu",
      supplierDebt: "Təchizatçılara borc",
      margin: "marja",
      openDebt: "Borclu sövdələri aç",
    },
    queue: "Qərar tələb edir",
    queueHint: "Əvvəlcə ən təcili və bahalı. Siyahını açmaq üçün sətrə basın.",
    allClear: "Hər şey nəzarət altındadır",
    allClearHint: "Hazırda qərar tələb edən siqnal yoxdur.",
    open: "Aç",
    severity: { critical: "Kritik", warning: "Diqqət", info: "Gözləmə" },
    signals: {
      overdue: ["Gecikmiş müraciətlər", "Müştəriyə cavab müddəti bitib"],
      noFirstResponse: ["İlk cavabsız müraciətlər", "Müştəriyə hələ heç kim cavab verməyib"],
      approvals: ["Təsdiq gözləyir", "Ləğv və qaytarmalar rəhbərin qərarını gözləyir"],
      problemBookings: ["Problemli rezervasiyalar", "Təchizatçı problem bildirib"],
      negativeMargin: ["Mənfi marjalı sövdələr", "Maya dəyəri satış qiymətindən yüksəkdir"],
      reconciliation: ["Pul uyğunsuzluqları", "Ödənişlər sifariş məbləği ilə uyğun gəlmir"],
      readyForBooking: ["Rezervasiyaya hazır, göndərilməyib", "Sifariş təsdiqlənib — rezervasiya göndərilməyib"],
      awaitingConfirmation: ["Təsdiqsiz rezervasiyalar", "Təchizatçının təsdiqi gözlənilir"],
      lowMargin: ["Marja 5%-dən aşağı", "Zərər həddində olan sövdələr"],
      missingCost: ["Maya dəyəri yoxdur", "Mənfəəti hesablamaq mümkün deyil"],
      waitingCustomer: ["Müştəri cavabını gözləyir", "Təklif göndərilib, müştəri cavab vermir"],
      waitingSupplier: ["Təchizatçı cavabını gözləyir", "Təchizatçıdan qiymət və ya mövcudluq sorğusu"],
    },
    money: "Sövdələr üzrə pul",
    moneyRows: { received: "Müştərilərdən alınıb", refunded: "Müştərilərə qaytarılıb", paid: "Təchizatçılara ödənilib", accumulated: "Şirkətdə qalır" },
    funnel: "Dövr hunisi",
    funnelRows: { requests: "Müraciətlər", orders: "Sifarişlər", bookings: "Təsdiqlənmiş rezervasiyalar", closed: "Bağlanmış sövdələr" },
    cancellations: "Ləğvlər",
    cancelRows: { requests: "müraciət", orders: "sifariş", bookings: "rezervasiya" },
    journal: "Qərarlar jurnalı",
    journalEmpty: "Dövr üzrə hələ qərar yoxdur",
    actions: {
      requestCancellation: "Ləğv tələb edilib",
      approveCancellation: "Ləğv təsdiqlənib",
      rejectCancellation: "Ləğv rədd edilib",
      cancel: "Ləğv edilib",
      close: "Sövdə bağlanıb",
      refund: "Qaytarma rəsmiləşdirilib",
    } as Record<string, string>,
    resources: { request: "müraciət", order: "sifariş", booking: "rezervasiya" } as Record<string, string>,
    blockError: "Blokun məlumatlarını yükləmək mümkün olmadı.",
    retry: "Təkrarla",
    ago: { now: "indicə", min: "dəq əvvəl", hour: "saat əvvəl", day: "gün əvvəl" },
  },
  en: {
    title: "Decision Center",
    subtitle: "What needs your decision right now",
    presets: { TODAY: "Today", CURRENT_WEEK: "Week", CURRENT_MONTH: "Month", CURRENT_QUARTER: "Quarter", CURRENT_YEAR: "Year" },
    analytics: "Sales analytics",
    vsPrev: "vs previous period",
    noPrev: "no comparison",
    kpi: {
      sales: "Sales",
      received: "Received from clients",
      profit: "Gross profit",
      clientDebt: "Client debt",
      supplierDebt: "Owed to suppliers",
      margin: "margin",
      openDebt: "Open deals with debt",
    },
    queue: "Needs a decision",
    queueHint: "Most urgent and most expensive first. Click a row to open the list.",
    allClear: "Everything is under control",
    allClearHint: "There are no signals that need a decision right now.",
    open: "Open",
    severity: { critical: "Critical", warning: "Attention", info: "Waiting" },
    signals: {
      overdue: ["Overdue requests", "The response deadline has passed"],
      noFirstResponse: ["Requests without a first reply", "Nobody has answered the client yet"],
      approvals: ["Pending approvals", "Cancellations and refunds wait for a manager"],
      problemBookings: ["Problem bookings", "The supplier reported a problem"],
      negativeMargin: ["Deals with negative margin", "Cost is higher than the sale price"],
      reconciliation: ["Money variances", "Payments do not match the order amount"],
      readyForBooking: ["Ready to book, not sent", "Order confirmed — booking not sent to the supplier"],
      awaitingConfirmation: ["Unconfirmed bookings", "Waiting for supplier confirmation"],
      lowMargin: ["Margin below 5%", "Deals close to a loss"],
      missingCost: ["Missing cost", "Profit cannot be calculated"],
      waitingCustomer: ["Waiting for the client", "Offer sent, the client has not replied"],
      waitingSupplier: ["Waiting for the supplier", "Price or availability check with the supplier"],
    },
    money: "Money on deals",
    moneyRows: { received: "Received from clients", refunded: "Refunded to clients", paid: "Paid to suppliers", accumulated: "Stays with the company" },
    funnel: "Period funnel",
    funnelRows: { requests: "Requests", orders: "Orders", bookings: "Confirmed bookings", closed: "Closed deals" },
    cancellations: "Cancellations",
    cancelRows: { requests: "requests", orders: "orders", bookings: "bookings" },
    journal: "Decision log",
    journalEmpty: "No decisions in this period yet",
    actions: {
      requestCancellation: "Cancellation requested",
      approveCancellation: "Cancellation approved",
      rejectCancellation: "Cancellation rejected",
      cancel: "Cancelled",
      close: "Deal closed",
      refund: "Refund issued",
    } as Record<string, string>,
    resources: { request: "request", order: "order", booking: "booking" } as Record<string, string>,
    blockError: "Could not load this block.",
    retry: "Retry",
    ago: { now: "just now", min: "min ago", hour: "h ago", day: "d ago" },
  },
} satisfies Record<Locale, unknown>;

type Copy = (typeof COPY)["ru"];
type SignalKey = keyof Copy["signals"];
type Severity = "critical" | "warning" | "info";

// ── Helpers ─────────────────────────────────────────────────────────────────

const intlLocale = (l: Locale) => (l === "az" ? "az-AZ" : l === "en" ? "en-GB" : "ru-RU");

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function money(v: unknown, currency: string, locale: Locale): string {
  return `${Math.round(num(v)).toLocaleString(intlLocale(locale))} ${currency}`;
}

function isPreset(v: string | null): v is Preset {
  return !!v && (PRESETS as readonly string[]).includes(v);
}

function relativeTime(iso: string, c: Copy, locale: Locale): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return c.ago.now;
  if (min < 60) return `${min} ${c.ago.min}`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} ${c.ago.hour}`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d} ${c.ago.day}`;
  return new Date(iso).toLocaleDateString(intlLocale(locale));
}

function settled<T>(r: PromiseSettledResult<T>, fallback: string): Block<T> {
  return r.status === "fulfilled" ? { data: r.value, error: null } : { data: null, error: (r.reason as Error)?.message || fallback };
}

// ── Small presentational pieces ─────────────────────────────────────────────

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2 || values.every((v) => v === 0)) return <div className="h-8" aria-hidden />;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(2)},${(28 - ((v - min) / span) * 24 - 2).toFixed(2)}`)
    .join(" ");
  return (
    <svg viewBox="0 0 100 28" preserveAspectRatio="none" className="h-8 w-full" aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

function Delta({ pct, upIsGood = true, c }: { pct: number | null | undefined; upIsGood?: boolean; c: Copy }) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) {
    return <span className="text-xs text-ink/55">{c.noPrev}</span>;
  }
  const rounded = Math.round(pct);
  const good = rounded === 0 ? null : (rounded > 0) === upIsGood;
  const tone = good === null ? "text-ink/60" : good ? "text-emerald-700" : "text-rose-700";
  const arrow = rounded > 0 ? "▲" : rounded < 0 ? "▼" : "•";
  return (
    <span className="text-xs text-ink/60">
      <span className={`font-semibold ${tone}`}>
        {arrow} {Math.abs(rounded)}%
      </span>{" "}
      {c.vsPrev}
    </span>
  );
}

function Card({ title, children, action, className = "" }: { title?: string; children: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-line bg-white p-5 shadow-[0_1px_2px_rgba(29,42,32,0.04)] ${className}`}>
      {(title || action) && (
        <div className="mb-4 flex items-center justify-between gap-3">
          {title && <h2 className="text-[15px] font-semibold tracking-tight text-ink" style={{ fontFamily: "var(--font-body)" }}>{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

function BlockError({ c, onRetry }: { c: Copy; onRetry: () => void }) {
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
      {c.blockError}{" "}
      <button type="button" onClick={onRetry} className="font-semibold underline underline-offset-2">
        {c.retry}
      </button>
    </div>
  );
}

function Skeleton({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-lg bg-panel ${className}`} />;
}

// ── Main component ──────────────────────────────────────────────────────────

export function DecisionCenter() {
  const locale = useLocale();
  const c: Copy = COPY[locale] ?? COPY.ru;
  const router = useRouter();
  const params = useSearchParams();
  const rawPreset = params.get("preset");
  const preset: Preset = isPreset(rawPreset) ? rawPreset : DEFAULT_PRESET;
  const presetQuery = `preset=${preset}&timezone=${encodeURIComponent(TIMEZONE)}`;

  const [loading, setLoading] = useState(true);
  const [dashboard, setDashboard] = useState<Block<DashboardPayload>>({ data: null, error: null });
  const [context, setContext] = useState<Block<DecisionContext>>({ data: null, error: null });
  const [finance, setFinance] = useState<Block<FinanceKpi>>({ data: null, error: null });
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      const [dash, ctx] = await Promise.allSettled([
        api.get<DashboardPayload>(`/sales-analytics/dashboard?${presetQuery}`),
        api.get<DecisionContext>("/finance/deals/decision-context"),
      ]);
      if (!alive) return;
      const dashBlock = settled(dash, c.blockError);
      setDashboard(dashBlock);
      setContext(settled(ctx, c.blockError));

      const period = dashBlock.data?.period;
      if (period?.start && period?.end) {
        const from = period.start.slice(0, 10);
        const to = new Date(new Date(period.end).getTime() - 1).toISOString().slice(0, 10);
        const [deals] = await Promise.allSettled([
          api.get<{ kpi?: FinanceKpi }>(`/finance/deals?pageSize=1&dateFrom=${from}&dateTo=${to}`),
        ]);
        if (!alive) return;
        const block = settled(deals, c.blockError);
        setFinance({ data: block.data?.kpi ?? null, error: block.error });
      } else {
        setFinance({ data: null, error: dashBlock.error });
      }
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [presetQuery, reloadKey, c.blockError]);

  const setPreset = (p: Preset) => {
    const next = new URLSearchParams(params.toString());
    next.set("preset", p);
    router.push(`?${next.toString()}`, { scroll: false });
  };

  const currency = String(finance.data?.currency ?? "AZN");
  const k = dashboard.data?.kpis ?? {};
  const series = dashboard.data?.series ?? [];
  const activityBase = `/app/analytics/sales/activity?${presetQuery}`;

  const signals = useMemo(() => {
    const b = context.data?.bottlenecks ?? {};
    const m = context.data?.margin ?? {};
    const issues = dashboard.data?.reconciliation?.issues ?? [];
    const issuesAmount = issues.reduce((s, i) => s + Math.abs(num(i.amount)), 0);
    const rows: Array<{
      key: SignalKey;
      severity: Severity;
      count: number;
      amount?: number;
      href: string;
      items?: MarginItem[];
    }> = [
      { key: "overdue", severity: "critical", count: num(b.overdueRequests ?? k.overdueRequests?.value), href: `${activityBase}&activityFilter=overdue` },
      { key: "noFirstResponse", severity: "critical", count: num(b.noFirstResponse), href: `${activityBase}&activityFilter=no_response` },
      { key: "approvals", severity: "critical", count: num(context.data?.approvals?.pending), href: "/app/finance/deals" },
      { key: "problemBookings", severity: "critical", count: num(b.problemBookings), href: "/app/finance/deals?status=PROBLEM" },
      { key: "negativeMargin", severity: "critical", count: num(m.negativeCount), amount: Math.abs(num(m.negativeAmount)), href: "/app/finance/deals?marginRisk=negative", items: m.negativeItems },
      { key: "reconciliation", severity: "critical", count: issues.length, amount: issuesAmount, href: "/app/analytics/sales?tab=reconciliation" },
      { key: "readyForBooking", severity: "warning", count: num(b.readyForBooking), href: "/app/finance/deals?status=READY_FOR_BOOKING" },
      { key: "awaitingConfirmation", severity: "warning", count: num(b.awaitingConfirmation), href: "/app/finance/deals?status=AWAITING_CONFIRMATION" },
      { key: "lowMargin", severity: "warning", count: num(m.lowMarginCount), href: "/app/finance/deals?marginRisk=low", items: m.lowMarginItems },
      { key: "missingCost", severity: "warning", count: num(m.missingCostCount), href: "/app/finance/deals?marginRisk=missing_cost", items: m.missingCostItems },
      { key: "waitingCustomer", severity: "info", count: num(b.waitingCustomer), href: `${activityBase}&activityFilter=waiting_customer` },
      { key: "waitingSupplier", severity: "info", count: num(b.waitingSupplier), href: `${activityBase}&activityFilter=waiting_supplier` },
    ];
    const rank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
    return rows
      .filter((r) => r.count > 0)
      .sort((a, b2) => rank[a.severity] - rank[b2.severity] || num(b2.amount) - num(a.amount) || b2.count - a.count);
  }, [context.data, dashboard.data, k.overdueRequests, activityBase]);

  const periodLabel = dashboard.data?.period
    ? `${new Date(dashboard.data.period.start).toLocaleDateString(intlLocale(locale), { timeZone: TIMEZONE })} — ${new Date(
        new Date(dashboard.data.period.end).getTime() - 1,
      ).toLocaleDateString(intlLocale(locale), { timeZone: TIMEZONE })}`
    : "";

  const sales = num(k.salesAmount?.value);
  const profit = num(k.grossProfit?.value);
  const marginPct = sales > 0 ? Math.round((profit / sales) * 1000) / 10 : null;

  const kpiCards: Array<{
    label: string;
    value: string;
    sub: React.ReactNode;
    trend?: number[];
    href?: string;
    tone?: "debt";
  }> = [
    {
      label: c.kpi.sales,
      value: money(sales, currency, locale),
      sub: <Delta pct={k.salesAmount?.pct} c={c} />,
      trend: series.map((s) => num(s.salesAmount)),
      href: `/app/analytics/sales?${presetQuery}`,
    },
    {
      label: c.kpi.received,
      value: money(finance.data?.clientReceived ?? k.capturedRevenue?.value, currency, locale),
      sub: <Delta pct={k.capturedRevenue?.pct} c={c} />,
      href: "/app/payments",
    },
    {
      label: c.kpi.profit,
      value: money(profit, currency, locale),
      sub: (
        <span className="text-xs text-ink/60">
          {marginPct !== null && (
            <>
              <span className="font-semibold text-ink/80">{marginPct.toLocaleString(intlLocale(locale))}%</span> {c.kpi.margin} ·{" "}
            </>
          )}
          <Delta pct={k.grossProfit?.pct} c={c} />
        </span>
      ),
    },
    {
      label: c.kpi.clientDebt,
      value: money(finance.data?.clientDebt, currency, locale),
      sub: <span className="text-xs text-brand">{c.kpi.openDebt} →</span>,
      href: "/app/finance/deals?hasClientDebt=1",
      tone: "debt",
    },
    {
      label: c.kpi.supplierDebt,
      value: money(finance.data?.supplierDebt, currency, locale),
      sub: <span className="text-xs text-brand">{c.kpi.openDebt} →</span>,
      href: "/app/finance/obligations",
      tone: "debt",
    },
  ];

  const funnel = [
    { label: c.funnelRows.requests, value: num(k.requestsTotal?.value) },
    { label: c.funnelRows.orders, value: num(k.ordersCreated?.value) },
    { label: c.funnelRows.bookings, value: num(k.bookingsConfirmed?.value) },
    { label: c.funnelRows.closed, value: num(k.closedDeals?.value) },
  ];
  const funnelMax = Math.max(1, ...funnel.map((f) => f.value));
  const cancelled = {
    requests: num(k.lostRequests?.value),
    orders: num(k.cancelledOrders?.value),
    bookings: num(context.data?.combinedBookings?.cancelled ?? k.cancelledBookings?.value),
  };
  const hasCancellations = cancelled.requests + cancelled.orders + cancelled.bookings > 0;

  const accumulated =
    num(finance.data?.clientReceived) - num(finance.data?.clientRefunded) - num(finance.data?.supplierPaid) + num(finance.data?.supplierRefunded);

  const severityStyle: Record<Severity, { dot: string; badge: string }> = {
    critical: { dot: "bg-rose-600", badge: "bg-rose-50 text-rose-700 ring-rose-200" },
    warning: { dot: "bg-amber-500", badge: "bg-amber-50 text-amber-800 ring-amber-200" },
    info: { dot: "bg-slate-400", badge: "bg-slate-50 text-slate-600 ring-slate-200" },
  };

  return (
    <div className="mx-auto max-w-[1400px] p-4 text-ink sm:p-6 lg:p-8">
      {/* 1. Header */}
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight" style={{ fontFamily: "var(--font-body)" }}>
            {c.title}
          </h1>
          <p className="mt-1 text-sm text-ink/65">
            {c.subtitle}
            {periodLabel && <span className="text-ink/50"> · {periodLabel}</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Period" className="flex rounded-xl border border-line bg-white p-1">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={p === preset}
                onClick={() => setPreset(p)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                  p === preset ? "bg-brand text-white shadow-sm" : "text-ink/65 hover:bg-panel hover:text-ink"
                }`}
              >
                {c.presets[p]}
              </button>
            ))}
          </div>
          <Link href={`/app/analytics/sales?${presetQuery}`} className="rounded-xl border border-line bg-white px-3 py-2 text-sm font-medium text-ink/80 hover:border-brand/40 hover:text-brand">
            {c.analytics} →
          </Link>
        </div>
      </header>

      {/* 2. KPI strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {kpiCards.map((card) => {
          const body = (
            <>
              <div className="text-[13px] font-medium text-ink/65">{card.label}</div>
              {loading && !dashboard.data ? (
                <Skeleton className="mt-2 h-8 w-32" />
              ) : (
                <div className={`mt-1.5 text-[26px] font-semibold leading-tight tracking-tight tabular-nums ${card.tone === "debt" && !card.value.startsWith("0 ") ? "text-ink" : "text-ink"}`}>
                  {card.value}
                </div>
              )}
              <div className="mt-1.5 min-h-[18px]">{card.sub}</div>
              {card.trend && (
                <div className="mt-2 text-brand/70">
                  <Sparkline values={card.trend} />
                </div>
              )}
            </>
          );
          return card.href ? (
            <Link
              key={card.label}
              href={card.href}
              className="block rounded-2xl border border-line bg-white p-4 shadow-[0_1px_2px_rgba(29,42,32,0.04)] transition hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-md"
            >
              {body}
            </Link>
          ) : (
            <div key={card.label} className="rounded-2xl border border-line bg-white p-4 shadow-[0_1px_2px_rgba(29,42,32,0.04)]">
              {body}
            </div>
          );
        })}
      </div>
      {finance.error && !loading && (
        <div className="mt-3">
          <BlockError c={c} onRetry={reload} />
        </div>
      )}

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        {/* 3. Needs a decision */}
        <Card
          title={c.queue}
          action={
            signals.length > 0 ? (
              <span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-200">
                {signals.reduce((s, r) => s + r.count, 0)}
              </span>
            ) : undefined
          }
        >
          <p className="-mt-2 mb-4 text-sm text-ink/60">{c.queueHint}</p>
          {context.error && dashboard.error ? (
            <BlockError c={c} onRetry={reload} />
          ) : loading && !context.data ? (
            <div className="space-y-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : signals.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-panel/60 px-6 py-12 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-100 text-lg text-emerald-700" aria-hidden>
                ✓
              </div>
              <div className="mt-3 font-semibold">{c.allClear}</div>
              <div className="mt-1 text-sm text-ink/60">{c.allClearHint}</div>
            </div>
          ) : (
            <ul className="divide-y divide-line/70 overflow-hidden rounded-xl border border-line">
              {signals.map((s) => {
                const [title, hint] = c.signals[s.key];
                const st = severityStyle[s.severity];
                return (
                  <li key={s.key}>
                    <Link href={s.href} className="group flex items-center gap-4 px-4 py-3 transition-colors hover:bg-panel/70">
                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{title}</span>
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${st.badge}`}>{c.severity[s.severity]}</span>
                        </div>
                        <div className="mt-0.5 text-sm text-ink/60">{hint}</div>
                        {s.items && s.items.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {s.items.slice(0, 3).map((item) => (
                              <span key={item.sequence} className="rounded-md bg-panel px-2 py-0.5 text-xs text-ink/70 tabular-nums">
                                {item.sequence} · {item.customerName ?? "—"} · {money(item.grossMargin, currency, locale)}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-xl font-semibold tabular-nums">{s.count}</div>
                        {s.amount ? <div className="text-xs text-ink/60 tabular-nums">{money(s.amount, currency, locale)}</div> : null}
                      </div>
                      <span className="hidden shrink-0 text-sm font-medium text-brand opacity-0 transition-opacity group-hover:opacity-100 sm:block">
                        {c.open} →
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {(dashboard.data?.reconciliation?.issues?.length ?? 0) > 0 && (
            <div className="mt-4 rounded-xl bg-panel/70 p-3">
              <div className="mb-2 text-xs font-semibold text-ink/70">{c.signals.reconciliation[0]}</div>
              <ul className="space-y-1">
                {(dashboard.data?.reconciliation?.issues ?? []).slice(0, 5).map((issue, i) => (
                  <li key={`${issue.orderCode}-${i}`} className="flex items-center justify-between gap-3 text-sm">
                    <span className="font-medium tabular-nums">{issue.orderCode}</span>
                    <span className="min-w-0 flex-1 truncate text-ink/65">{saReconciliationKind(locale, String(issue.kind))}</span>
                    <span className="tabular-nums">{money(issue.amount, currency, locale)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>

        {/* 4. Side column */}
        <div className="space-y-6">
          <Card title={c.money}>
            {finance.error ? (
              <BlockError c={c} onRetry={reload} />
            ) : loading && !finance.data ? (
              <div className="space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-5 w-full" />
                ))}
              </div>
            ) : (
              <dl className="space-y-2.5 text-sm">
                {[
                  [c.moneyRows.received, finance.data?.clientReceived],
                  [c.moneyRows.refunded, finance.data?.clientRefunded],
                  [c.moneyRows.paid, finance.data?.supplierPaid],
                ].map(([label, value]) => (
                  <div key={String(label)} className="flex items-baseline justify-between gap-3">
                    <dt className="text-ink/65">{label}</dt>
                    <dd className="font-medium tabular-nums">{money(value, currency, locale)}</dd>
                  </div>
                ))}
                <div className="flex items-baseline justify-between gap-3 border-t border-line pt-2.5">
                  <dt className="font-medium">{c.moneyRows.accumulated}</dt>
                  <dd className="text-lg font-semibold text-brand tabular-nums">{money(accumulated, currency, locale)}</dd>
                </div>
              </dl>
            )}
          </Card>

          <Card title={c.funnel}>
            {loading && !dashboard.data ? (
              <Skeleton className="h-28 w-full" />
            ) : (
              <>
                <ul className="space-y-2.5">
                  {funnel.map((f) => (
                    <li key={f.label}>
                      <div className="mb-1 flex items-baseline justify-between text-sm">
                        <span className="text-ink/70">{f.label}</span>
                        <span className="font-semibold tabular-nums">{f.value}</span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-panel">
                        <div className="h-full rounded-full bg-brand/70" style={{ width: `${(f.value / funnelMax) * 100}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
                {hasCancellations && (
                  <p className="mt-4 text-sm text-ink/65">
                    <span className="font-medium text-ink/80">{c.cancellations}:</span> {c.cancelRows.requests} {cancelled.requests} · {c.cancelRows.orders}{" "}
                    {cancelled.orders} · {c.cancelRows.bookings} {cancelled.bookings}
                  </p>
                )}
              </>
            )}
          </Card>

          <Card title={c.journal}>
            {context.error ? (
              <BlockError c={c} onRetry={reload} />
            ) : (context.data?.recentDecisions ?? []).length === 0 ? (
              <p className="text-sm text-ink/55">{loading ? "…" : c.journalEmpty}</p>
            ) : (
              <ul className="space-y-3">
                {(context.data?.recentDecisions ?? []).slice(0, 6).map((d) => (
                  <li key={d.id} className="flex items-start justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium">
                        {c.actions[d.action] ?? d.action}
                        {d.resource && c.resources[d.resource.toLowerCase()] ? (
                          <span className="font-normal text-ink/55"> · {c.resources[d.resource.toLowerCase()]}</span>
                        ) : null}
                      </div>
                      <div className="text-xs text-ink/55">{d.username ?? "—"}</div>
                    </div>
                    <span className="shrink-0 text-xs text-ink/50">{relativeTime(d.createdAt, c, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
