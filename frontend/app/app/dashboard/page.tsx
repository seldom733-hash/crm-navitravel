"use client";

/**
 * Work desk — /app/dashboard (variant A).
 *
 * A personal screen with what to do today instead of a grid of menu tiles:
 * four headline numbers and up to four lists, chosen by role
 * (lib/dashboard.ts → blocksForRole). Every row opens its deal, every list
 * title opens the registry with the matching filter.
 *
 * The data comes from the deal registry API, which the server already limits
 * to what the user may see: a sales manager gets only their own deals.
 * Each list loads on its own, so one failing request never blanks the page.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CircleHelp, MessageCircle, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { useCurrentUser } from "@/lib/use-user";
import { useLocale, type Locale } from "@/lib/i18n";
import {
  awaitingPayment,
  blocksForRole,
  formatPhone,
  waitingFor,
  daysUntil,
  deskDate,
  formatMoney,
  needsAttention,
  newRequests,
  partOfDay,
  ruPlural,
  serviceLabel,
  supplierDebts,
  supplierLabel,
  upcomingTrips,
  type AttentionItem,
  type DeskBlock,
  type DeskChat,
  type DeskDeal,
} from "@/lib/dashboard";

interface DealsPage { items: DeskDeal[]; total?: number }
interface Summary { salesAmount: string; grossMargin: string; clientDebt: string; supplierDebt: string; count: number; currency?: string }

type Text = Record<Locale, string>;
const T = (ru: string, az: string, en: string): Text => ({ ru, az, en });

const TEXT = {
  greeting: { morning: T("Доброе утро", "Sabahınız xeyir", "Good morning"), day: T("Добрый день", "Günortanız xeyir", "Good afternoon"), evening: T("Добрый вечер", "Axşamınız xeyir", "Good evening") },
  newRequest: T("Создать заявку", "Müraciət yarat", "New request"),
  help: T("Справка", "Kömək", "Help"),
  all: T("Все", "Hamısı", "All"),
  empty: T("Сейчас здесь пусто", "Hələlik boşdur", "Nothing here right now"),
  chats: {
    title: T("Без ответа в WhatsApp", "WhatsApp-da cavabsız", "Unanswered on WhatsApp"),
    open: T("Открыть WhatsApp", "WhatsApp-ı aç", "Open WhatsApp"),
    empty: T("Все клиенты получили ответ", "Bütün müştərilərə cavab verilib", "Every client got an answer"),
    matched: T("Клиент найден", "Müştəri tapıldı", "Client found"),
    unmatched: T("Неизвестный номер", "Naməlum nömrə", "Unknown number"),
    ambiguous: T("Несколько клиентов", "Bir neçə müştəri", "Several clients"),
    deal: T("Сделка", "Sövdələşmə", "Deal"),
    noDeal: T("Сделки нет", "Sövdələşmə yoxdur", "No deal yet"),
    more: T("Ещё", "Daha", "More"),
    longest: T("Дольше всех ждёт", "Ən uzun gözləyən", "Longest wait"),
    waits: T("ждёт", "gözləyir", "waits"),
    noManager: T("Не распределено", "Təyin edilməyib", "Not assigned"),
  },
  failed: T("Не удалось загрузить", "Yükləmək alınmadı", "Could not load"),
  loading: T("Загрузка…", "Yüklənir…", "Loading…"),
  kpi: {
    sales: { own: T("Мои продажи", "Mənim satışlarım", "My sales"), all: T("Продажи", "Satışlar", "Sales") },
    margin: T("Валовая маржа", "Ümumi marja", "Gross margin"),
    clientDebt: { own: T("Мне должны клиенты", "Müştərilərin mənə borcu", "Clients owe me"), all: T("Долг клиентов", "Müştəri borcu", "Client debt") },
    supplierDebt: T("Долг поставщикам", "Təchizatçılara borc", "Owed to suppliers"),
    deals: T("сделок", "sövdələşmə", "deals"),
      byMine: T("по моим сделкам", "mənim sövdələşmələrim üzrə", "on my deals"),
    byAll: T("по всем сделкам", "bütün sövdələşmələr üzrə", "on all deals"),
  },
  block: {
    new: T("Новые заявки: ответить первыми", "Yeni müraciətlər: ilk cavab verin", "New requests: answer first"),
    awaitingPayment: T("Ждут оплаты клиента", "Müştəri ödənişi gözlənilir", "Awaiting client payment"),
    trips: T("Ближайшие поездки · 30 дней", "Yaxın səfərlər · 30 gün", "Upcoming trips · 30 days"),
    attention: T("Требует внимания", "Diqqət tələb edir", "Needs attention"),
    supplierDebt: T("Оплатить поставщикам", "Təchizatçılara ödəniş", "Pay suppliers"),
  },
  departs: T("Вылет", "Uçuş", "Departs"),
  daysLeft: T("осталось {n} дн.", "{n} gün qalıb", "{n} days left"),
  today: T("сегодня", "bu gün", "today"),
  serviceEnded: T("Услуга закончилась", "Xidmət bitib", "Service ended"),
  tourists: T("туристов", "turist", "travelers"),
  from: T("с", "", "from"),
  negativeMargin: T("Маржа отрицательная: продажа ниже себестоимости", "Marja mənfidir: satış maya dəyərindən aşağıdır", "Negative margin: sold below cost"),
  notClosed: T("Услуга оказана, сделку не закрыть: долг клиента {c}, поставщику {s}", "Xidmət göstərilib, sövdələşmə bağlanmır: müştəri borcu {c}, təchizatçıya {s}", "Service delivered, deal cannot close: client owes {c}, supplier is owed {s}"),
  notClosedBadge: T("Не закрыта", "Bağlanmayıb", "Not closed"),
  noAccess: T("Разделы для вашей роли — в меню слева.", "Rolunuz üçün bölmələr soldakı menyudadır.", "Your sections are in the menu on the left."),
} as const;

const BLOCK_DOT: Record<DeskBlock, string> = {
  new: "bg-emerald-600",
  awaitingPayment: "bg-amber-500",
  trips: "bg-sky-600",
  attention: "bg-rose-600",
  supplierDebt: "bg-violet-600",
};

/** Registry link behind each list title. */
const BLOCK_LINK: Record<DeskBlock, string> = {
  new: "/app/finance/deals?stage=REQUEST&status=NEW",
  awaitingPayment: "/app/finance/deals?hasClientDebt=1",
  trips: "/app/finance/deals",
  attention: "/app/finance/deals?marginRisk=negative",
  supplierDebt: "/app/finance/obligations",
};

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shortDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function useDeals(path: string | null): { rows: DeskDeal[]; state: "loading" | "ok" | "failed" } {
  const [rows, setRows] = useState<DeskDeal[]>([]);
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  useEffect(() => {
    if (!path) return;
    let alive = true;
    setState("loading");
    api.get<DealsPage>(path)
      .then((res) => { if (alive) { setRows(res.items ?? []); setState("ok"); } })
      .catch(() => { if (alive) setState("failed"); });
    return () => { alive = false; };
  }, [path]);
  return { rows, state };
}

interface WaitingDialog {
  conversationId: string;
  phone: string | null;
  matchingStatus: DeskChat["matchingStatus"];
  customerId: string | null;
  customerName: string | null;
  preview: string | null;
  waitingSince: string;
  messages: number;
  managerId: string | null;
  managerName: string | null;
  dealSequence: string | null;
}
interface WaitingReport {
  total: number;
  oldestSince: string | null;
  byManager: Array<{ managerId: string | null; managerName: string | null; count: number; oldestSince: string }>;
  items: WaitingDialog[];
}

/**
 * Dialogs waiting for an answer (GET /dashboard/whatsapp-waiting): the
 * client wrote after our last answer. Opening a dialog does not count as an
 * answer. Refreshes every 30 s while the tab is visible.
 */
function useWaitingChats(enabled: boolean) {
  const [report, setReport] = useState<WaitingReport | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  const [at, setAt] = useState(() => new Date());
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      try {
        const res = await api.get<WaitingReport>("/dashboard/whatsapp-waiting");
        if (alive) { setReport(res); setAt(new Date()); setState("ok"); }
      } catch {
        if (alive) setState("failed");
      }
    };
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => { alive = false; clearInterval(timer); };
  }, [enabled]);
  return { report, total: report?.total ?? 0, state, at };
}

export default function WorkDeskPage() {
  const user = useCurrentUser();
  const locale = useLocale();
  const L = (text: Text) => text[locale];
  const [now] = useState(() => new Date());
  const canDeals = Boolean(user?.permissions.includes("finance.overview.read"));
  const own = user?.role === "SALES_MANAGER";
  // The block is for those who answer clients and for those who supervise them.
  const supervisor = ["SALES_HEAD", "DIRECTOR", "ADMIN"].includes(user?.role ?? "");
  const canAnswer = Boolean(user?.permissions.includes("whatsapp.read")) && (supervisor || Boolean(user?.permissions.includes("whatsapp.send")));
  const chats = useWaitingChats(canAnswer);
  // A sales manager reads every deal, but the desk shows the work assigned to them.
  const mine = own ? "&scope=my" : "";
  const blocks = blocksForRole(user?.role);
  const needs = (block: DeskBlock) => canDeals && blocks.includes(block);

  const today = isoDay(now);
  const in30 = isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30));
  const qNew = useDeals(needs("new") ? `/finance/deals?stage=REQUEST&status=NEW&pageSize=20${mine}` : null);
  const qPay = useDeals(needs("awaitingPayment") ? `/finance/deals?hasClientDebt=1&sortBy=serviceDate&sortDirection=asc&pageSize=50${mine}` : null);
  const qSup = useDeals(needs("supplierDebt") ? `/finance/deals?sortBy=serviceDate&sortDirection=asc&pageSize=100${mine}` : null);
  const qTrips = useDeals(needs("trips") ? `/finance/deals?dateField=serviceDate&dateFrom=${today}&dateTo=${in30}&sortBy=serviceDate&sortDirection=asc&pageSize=50${mine}` : null);
  const qNeg = useDeals(needs("attention") ? `/finance/deals?marginRisk=negative&pageSize=50${mine}` : null);
  const qDone = useDeals(needs("attention") ? `/finance/deals?status=COMPLETED&pageSize=50${mine}` : null);

  const [summary, setSummary] = useState<Summary | null>(null);
  useEffect(() => {
    if (!canDeals) return;
    let alive = true;
    api.get<Summary>(`/finance/deals/summary${own ? "?scope=my" : ""}`).then((res) => { if (alive) setSummary(res); }).catch(() => undefined);
    return () => { alive = false; };
  }, [canDeals, own]);

  const lists = useMemo(() => {
    const attentionRows = [...qNeg.rows, ...qDone.rows.filter((d) => !qNeg.rows.some((n) => n.sequence === d.sequence))];
    return {
      new: { items: newRequests(qNew.rows), state: qNew.state },
      awaitingPayment: { items: awaitingPayment(qPay.rows), state: qPay.state },
      supplierDebt: { items: supplierDebts(qSup.rows), state: qSup.state },
      trips: { items: upcomingTrips(qTrips.rows, now), state: qTrips.state },
      attention: {
        items: needsAttention(attentionRows),
        state: qNeg.state === "failed" && qDone.state === "failed" ? "failed" as const : qNeg.state === "loading" || qDone.state === "loading" ? "loading" as const : "ok" as const,
      },
    };
  }, [qNew, qPay, qSup, qTrips, qNeg, qDone, now]);

  if (!user) return <div className="p-8 text-sm text-ink/60">{L(TEXT.loading)}</div>;

  const firstName = (user.fullName ?? user.username).split(/\s+/)[0];
  const dateLine = deskDate(now, locale);
  const canCreate = user.permissions.includes("order.edit_noncritical");
  const canWhatsApp = user.permissions.includes("whatsapp.read");
  const debtCount = lists.awaitingPayment.items.length;

  return (
    <div className="mx-auto max-w-[1400px] p-4 text-ink sm:p-6 lg:p-8">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight">{L(TEXT.greeting[partOfDay(now)])}, {firstName}</h1>
          <p className="mt-1 text-sm text-ink/60">{dateLine}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <Link href="/app/requests/create" className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2">
              <Plus className="size-4" aria-hidden="true" />{L(TEXT.newRequest)}
            </Link>
          )}
          {canWhatsApp && (
            <Link href="/app/whatsapp" className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-3.5 py-2 text-sm font-medium hover:border-brand">
              <MessageCircle className="size-4" aria-hidden="true" />WhatsApp
              {canAnswer && chats.total > 0 && <span className="rounded-full bg-amber-400 px-1.5 text-[11px] font-semibold leading-5 text-ink tabular-nums">{chats.total}</span>}
            </Link>
          )}
          <Link href="/app/help" className="inline-flex size-9 items-center justify-center rounded-full border border-line bg-white text-ink/70 hover:border-brand hover:text-ink" title={L(TEXT.help)} aria-label={L(TEXT.help)}>
            <CircleHelp className="size-4" aria-hidden="true" />
          </Link>
        </div>
      </header>

      {!canDeals ? (
        <p className="rounded-xl border border-line bg-white p-6 text-sm text-ink/70">{L(TEXT.noAccess)}</p>
      ) : (
        <>
          <section className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="KPI" data-testid="desk-kpi">
            <Kpi label={L(own ? TEXT.kpi.sales.own : TEXT.kpi.sales.all)} value={summary ? formatMoney(summary.salesAmount, summary.currency) : "—"} hint={summary ? `${summary.count} ${locale === "ru" ? ruPlural(summary.count, "сделка", "сделки", "сделок") : L(TEXT.kpi.deals)}` : ""} />
            <Kpi label={L(TEXT.kpi.margin)} value={summary ? formatMoney(summary.grossMargin, summary.currency) : "—"} hint={L(own ? TEXT.kpi.byMine : TEXT.kpi.byAll)} />
            <Kpi label={L(own ? TEXT.kpi.clientDebt.own : TEXT.kpi.clientDebt.all)} value={summary ? formatMoney(summary.clientDebt, summary.currency) : "—"} hint={lists.awaitingPayment.state === "ok" ? `${debtCount} ${locale === "ru" ? ruPlural(debtCount, "сделка", "сделки", "сделок") : L(TEXT.kpi.deals)}` : ""} tone={summary && Number(summary.clientDebt) > 0 ? "warn" : undefined} href={BLOCK_LINK.awaitingPayment} />
            <Kpi label={L(TEXT.kpi.supplierDebt)} value={summary ? formatMoney(summary.supplierDebt, summary.currency) : "—"} hint={L(own ? TEXT.kpi.byMine : TEXT.kpi.byAll)} />
          </section>

          {canAnswer && <WaitingChats report={chats.report} state={chats.state} now={chats.at} locale={locale} supervisor={supervisor} />}

          <div className="grid gap-4 lg:grid-cols-2">
            {blocks.map((block) => (
              <DeskList key={block} block={block} title={L(TEXT.block[block])} allLabel={L(TEXT.all)} state={lists[block].state} empty={L(TEXT.empty)} failed={L(TEXT.failed)} loading={L(TEXT.loading)} count={lists[block].items.length}>
                {block === "attention"
                  ? (lists.attention.items as AttentionItem[]).slice(0, 6).map((item) => <AttentionRow key={item.deal.sequence} item={item} locale={locale} />)
                  : (lists[block].items as DeskDeal[]).slice(0, 6).map((deal) => <DealRow key={deal.sequence} deal={deal} block={block} now={now} locale={locale} />)}
              </DeskList>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const CHAT_BADGE: Record<DeskChat["matchingStatus"], { text: keyof typeof TEXT.chats; cls: string }> = {
  MATCHED: { text: "matched", cls: "bg-emerald-50 text-emerald-800" },
  UNMATCHED: { text: "unmatched", cls: "bg-amber-50 text-amber-800" },
  AMBIGUOUS: { text: "ambiguous", cls: "bg-sky-50 text-sky-800" },
};

function WaitingChats({ report, state, now, locale, supervisor }: { report: WaitingReport | null; state: "loading" | "ok" | "failed"; now: Date; locale: Locale; supervisor: boolean }) {
  const L = (text: Text) => text[locale];
  const total = report?.total ?? 0;
  const rows = (report?.items ?? []).slice(0, supervisor ? 8 : 5);
  return (
    <section className="mb-4 rounded-xl border border-line bg-white shadow-sm" data-testid="desk-whatsapp">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <MessageCircle className="size-4 text-emerald-700" aria-hidden="true" />
          {L(TEXT.chats.title)}
          {state === "ok" && total > 0 && <span className="rounded-full bg-amber-400 px-1.5 text-[11px] font-semibold leading-5 tabular-nums">{total}</span>}
        </h2>
        <div className="flex items-center gap-4">
          {state === "ok" && report?.oldestSince && (
            <span className="text-xs text-ink/60">{L(TEXT.chats.longest)}: <b className="font-semibold text-rose-700 tabular-nums">{waitingFor(report.oldestSince, now, locale)}</b></span>
          )}
          <Link href="/app/whatsapp" className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand hover:underline">
            {L(TEXT.chats.open)}<ArrowRight className="size-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>
      {supervisor && state === "ok" && report && report.byManager.length > 0 && (
        <div className="flex flex-wrap gap-2 border-b border-line/70 px-4 py-3" data-testid="desk-whatsapp-managers">
          {report.byManager.map((m) => (
            <div key={m.managerId ?? "none"} className="rounded-lg border border-line bg-canvas/40 px-3 py-2">
              <div className="text-xs text-ink/60">{m.managerName ?? L(TEXT.chats.noManager)}</div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <span className="text-lg font-semibold tabular-nums">{m.count}</span>
                <span className="text-xs text-ink/55">{L(TEXT.chats.waits)} <b className="font-semibold text-ink/80 tabular-nums">{waitingFor(m.oldestSince, now, locale)}</b></span>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="divide-y divide-line/60">
        {state === "loading" && <p className="px-4 py-5 text-sm text-ink/50">{L(TEXT.loading)}</p>}
        {state === "failed" && <p className="px-4 py-5 text-sm text-rose-700">{L(TEXT.failed)}</p>}
        {state === "ok" && rows.length === 0 && <p className="px-4 py-5 text-sm text-ink/50">{L(TEXT.chats.empty)}</p>}
        {state === "ok" && rows.map((chat) => {
          const badge = CHAT_BADGE[chat.matchingStatus];
          return (
            <Link key={chat.conversationId} href={`/app/whatsapp?c=${encodeURIComponent(chat.conversationId)}`} className="flex items-start gap-3 px-4 py-3 hover:bg-canvas/60 focus-visible:bg-canvas/60 focus-visible:outline-none">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-semibold">{chat.customerName ?? formatPhone(chat.phone)}</span>
                  {chat.customerName && <span className="text-xs text-ink/50 tabular-nums">{formatPhone(chat.phone)}</span>}
                </div>
                <p className="mt-0.5 truncate text-sm text-ink/75">{chat.preview ?? "—"}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                  <span className={`rounded-full px-2 py-0.5 font-medium ${badge.cls}`}>{L(TEXT.chats[badge.text])}</span>
                  {chat.matchingStatus === "MATCHED" && <span className="text-ink/55">{chat.dealSequence ? `${L(TEXT.chats.deal)} ${chat.dealSequence}` : L(TEXT.chats.noDeal)}</span>}
                  {supervisor && <span className="text-ink/55">· {chat.managerName ?? L(TEXT.chats.noManager)}</span>}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="text-xs font-medium text-ink/70 tabular-nums">{waitingFor(chat.waitingSince, now, locale)}</span>
                {chat.messages > 1 && <span className="rounded-full bg-emerald-600 px-1.5 text-[11px] font-semibold leading-5 text-white tabular-nums">{chat.messages}</span>}
              </div>
            </Link>
          );
        })}
        {state === "ok" && total > rows.length && (
          <Link href="/app/whatsapp" className="block px-4 py-2.5 text-xs font-medium text-brand hover:underline">{L(TEXT.chats.more)}: {total - rows.length}</Link>
        )}
      </div>
    </section>
  );
}

function Kpi({ label, value, hint, tone, href }: { label: string; value: string; hint: string; tone?: "warn"; href?: string }) {
  const body = (
    <>
      <div className="text-xs text-ink/60">{label}</div>
      <div className={`mt-1 text-[22px] font-semibold tabular-nums ${tone === "warn" ? "text-amber-700" : "text-ink"}`}>{value}</div>
      <div className="mt-0.5 min-h-4 text-xs text-ink/50">{hint}</div>
    </>
  );
  const cls = "block rounded-xl border border-line bg-white px-4 py-3 shadow-sm";
  return href ? <Link href={href} className={`${cls} hover:border-brand`}>{body}</Link> : <div className={cls}>{body}</div>;
}

function DeskList({ block, title, allLabel, count, state, empty, failed, loading, children }: {
  block: DeskBlock; title: string; allLabel: string; count: number; state: "loading" | "ok" | "failed";
  empty: string; failed: string; loading: string; children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-line bg-white shadow-sm" data-testid={`desk-${block}`}>
      <div className="flex items-center justify-between gap-3 border-b border-line/70 px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <span className={`size-2 rounded-full ${BLOCK_DOT[block]}`} aria-hidden="true" />
          {title}
        </h2>
        <Link href={BLOCK_LINK[block]} className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand hover:underline">
          {state === "ok" && <span className="mr-1 text-ink/50">{count}</span>}
          {allLabel}<ArrowRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>
      <div className="divide-y divide-line/60">
        {state === "loading" && <p className="px-4 py-6 text-sm text-ink/50">{loading}</p>}
        {state === "failed" && <p className="px-4 py-6 text-sm text-rose-700">{failed}</p>}
        {state === "ok" && count === 0 && <p className="px-4 py-6 text-sm text-ink/50">{empty}</p>}
        {state === "ok" && children}
      </div>
    </section>
  );
}

function DealRow({ deal, block, now, locale }: { deal: DeskDeal; block: DeskBlock; now: Date; locale: Locale }) {
  const L = (text: Text) => text[locale];
  const left = daysUntil(deal.serviceDate, now);
  let detail: string;
  let amount: string;
  let amountTone = "text-ink";
  if (block === "new") {
    const tourists = deal.travelerCount
      ? `${deal.travelerCount} ${locale === "ru" ? ruPlural(deal.travelerCount, "турист", "туриста", "туристов") : L(TEXT.tourists)}`
      : null;
    const parts = [serviceLabel(deal), tourists, deal.serviceDate ? `${L(TEXT.from)} ${shortDate(deal.serviceDate)}`.trim() : null];
    detail = parts.filter(Boolean).join(" · ");
    amount = formatMoney(deal.salesAmount, deal.currency ?? "AZN");
  } else if (block === "awaitingPayment") {
    detail = deal.status === "COMPLETED"
      ? `${L(TEXT.serviceEnded)} ${shortDate(deal.serviceDate)}`
      : `${L(TEXT.departs)} ${shortDate(deal.serviceDate)}${left !== null && left >= 0 ? ` · ${left === 0 ? L(TEXT.today) : L(TEXT.daysLeft).replace("{n}", String(left))}` : ""}`;
    amount = formatMoney(deal.clientDebt, deal.currency ?? "AZN");
    amountTone = "text-amber-700";
  } else if (block === "supplierDebt") {
    detail = [supplierLabel(deal), `${L(TEXT.departs)} ${shortDate(deal.serviceDate)}`].filter(Boolean).join(" · ");
    amount = formatMoney(deal.supplierDebt, deal.currency ?? "AZN");
    amountTone = "text-violet-700";
  } else {
    detail = [serviceLabel(deal), supplierLabel(deal)].filter(Boolean).join(" · ");
    amount = shortDate(deal.serviceDate);
  }
  return (
    <Link href={`/app/finance/deals/${deal.sequence}`} className="grid grid-cols-[auto_1fr_auto] items-center gap-3 px-4 py-2.5 hover:bg-panel/70">
      <span className="font-mono text-xs text-brand">{deal.sequence}</span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{deal.customerName}</span>
        {detail && <span className="block truncate text-xs text-ink/55">{detail}</span>}
      </span>
      <span className={`text-sm font-semibold tabular-nums ${amountTone}`}>{amount}</span>
    </Link>
  );
}

function AttentionRow({ item, locale }: { item: AttentionItem; locale: Locale }) {
  const { deal, reason } = item;
  const currency = deal.currency ?? "AZN";
  const detail = reason === "negativeMargin"
    ? TEXT.negativeMargin[locale]
    : TEXT.notClosed[locale].replace("{c}", formatMoney(deal.clientDebt, currency)).replace("{s}", formatMoney(deal.supplierDebt, currency));
  return (
    <Link href={`/app/finance/deals/${deal.sequence}`} className="grid grid-cols-[auto_1fr_auto] items-center gap-3 px-4 py-2.5 hover:bg-panel/70">
      <span className="font-mono text-xs text-brand">{deal.sequence}</span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{deal.customerName}</span>
        <span className="block text-xs text-ink/55">{detail}</span>
      </span>
      <span className="text-sm font-semibold tabular-nums text-rose-700">
        {reason === "negativeMargin" ? formatMoney(deal.grossMargin, currency) : TEXT.notClosedBadge[locale]}
      </span>
    </Link>
  );
}
