/**
 * Personal work desk (/app/dashboard): which deals go into which list.
 * Pure functions over the deal registry rows, so they are easy to test.
 * A sales manager's desk asks the registry for scope "my" (own deals).
 */

export interface DeskDeal {
  sequence: string;
  stage: string;
  customerId?: string | null;
  managerId?: string | null;
  status: string;
  customerName: string;
  productTitle?: string | null;
  productType?: string | null;
  travelerCount?: number | null;
  supplierName?: string | null;
  salesAmount: string;
  grossMargin: string;
  clientDebt: string;
  supplierDebt: string;
  serviceDate: string | null;
  createdAt: string;
  currency?: string | null;
  isCancelledDeal?: boolean;
  closedAt?: string | null;
  services?: Array<{ title?: string | null; type?: string | null; supplierName?: string | null }>;
}

export type DeskBlock = "new" | "awaitingPayment" | "trips" | "attention" | "supplierDebt";

export type AttentionReason = "negativeMargin" | "notClosed";

export interface AttentionItem {
  deal: DeskDeal;
  reason: AttentionReason;
}

const CLOSED_STATUSES = new Set(["CLOSED", "FULFILLED"]);
const CANCELLED_STATUSES = new Set(["CANCELLED", "CANCELLED_BY_CUSTOMER", "SUPPLIER_REJECTED", "REJECTED", "UNAVAILABLE", "EXPIRED"]);
/** Service was delivered but the deal is not closed yet. */
const DONE_STATUSES = new Set(["COMPLETED"]);

const DAY = 24 * 60 * 60 * 1000;

const num = (value: string | number | null | undefined): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

export function isLive(deal: DeskDeal): boolean {
  return !deal.isCancelledDeal && !CANCELLED_STATUSES.has(deal.status) && !CLOSED_STATUSES.has(deal.status);
}

const byServiceDate = (a: DeskDeal, b: DeskDeal) =>
  (a.serviceDate ? Date.parse(a.serviceDate) : Infinity) - (b.serviceDate ? Date.parse(b.serviceDate) : Infinity);

/** Start of the given day in local time. */
function dayStart(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

/** New requests nobody has answered yet, newest first. */
export function newRequests(rows: DeskDeal[]): DeskDeal[] {
  return rows
    .filter((d) => d.stage === "REQUEST" && d.status === "NEW" && isLive(d))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/** Deals where the client still owes money, nearest trip first. */
export function awaitingPayment(rows: DeskDeal[]): DeskDeal[] {
  return rows.filter((d) => !d.isCancelledDeal && num(d.clientDebt) > 0).sort(byServiceDate);
}

/** Deals where the company still owes the supplier, nearest trip first. */
export function supplierDebts(rows: DeskDeal[]): DeskDeal[] {
  return rows.filter((d) => !d.isCancelledDeal && num(d.supplierDebt) > 0).sort(byServiceDate);
}

/** Trips starting from today within `days` days, soonest first. */
export function upcomingTrips(rows: DeskDeal[], now: Date, days = 30): DeskDeal[] {
  const from = dayStart(now);
  const to = from + days * DAY;
  return rows
    .filter((d) => {
      if (!d.serviceDate || !isLive(d) || DONE_STATUSES.has(d.status)) return false;
      const at = Date.parse(d.serviceDate);
      return at >= from && at < to;
    })
    .sort(byServiceDate);
}

/**
 * What needs a decision: a sale below cost, or a delivered service whose
 * deal cannot be closed because money is still owed.
 */
export function needsAttention(rows: DeskDeal[]): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const deal of rows) {
    if (deal.isCancelledDeal || CANCELLED_STATUSES.has(deal.status)) continue;
    if (num(deal.grossMargin) < 0) items.push({ deal, reason: "negativeMargin" });
    else if (DONE_STATUSES.has(deal.status) && (num(deal.clientDebt) > 0 || num(deal.supplierDebt) > 0)) items.push({ deal, reason: "notClosed" });
  }
  return items;
}

/** Whole days from today to the date (0 = today); null without a date. */
export function daysUntil(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const at = new Date(iso);
  const target = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
  return Math.round((target - dayStart(now)) / DAY);
}

/** Which lists each role sees, in order. */
export function blocksForRole(role: string | undefined): DeskBlock[] {
  switch (role) {
    case "FINANCE":
      return ["awaitingPayment", "supplierDebt", "attention", "trips"];
    case "DIRECTOR":
    case "ADMIN":
      return ["attention", "awaitingPayment", "new", "supplierDebt"];
    case "SALES_HEAD":
      return ["new", "attention", "awaitingPayment", "trips"];
    default:
      return ["new", "awaitingPayment", "trips", "attention"];
  }
}

/** "morning" before 12, "day" before 18, else "evening". */
export function partOfDay(now: Date): "morning" | "day" | "evening" {
  const h = now.getHours();
  return h < 12 ? "morning" : h < 18 ? "day" : "evening";
}

/** Money as "18 620 AZN" (no decimals when whole), keeping the minus sign. */
export function formatMoney(value: string | number | null | undefined, currency = "AZN"): string {
  const n = num(value);
  const whole = Math.abs(n % 1) < 0.005;
  const text = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })
    .format(Math.abs(n))
    .replace(/\u00a0|\u202f/g, " ");
  return `${n < 0 ? "−" : ""}${text} ${currency}`;
}

const blank = (value: string | null | undefined) => !value || value.trim() === "" || value.trim() === "—";

/** What was sold: the first service title ("+2" for more), else the product. */
export function serviceLabel(deal: DeskDeal): string | null {
  const titles = (deal.services ?? []).map((s) => s.title).filter((t): t is string => !blank(t));
  if (titles.length > 0) return titles.length > 1 ? `${titles[0]} +${titles.length - 1}` : titles[0];
  if (!blank(deal.productTitle)) return deal.productTitle!.trim();
  return blank(deal.productType) ? null : deal.productType!.trim();
}

/** Supplier of the deal: the deal's own, else the first service's. */
export function supplierLabel(deal: DeskDeal): string | null {
  if (!blank(deal.supplierName)) return deal.supplierName!.trim();
  const named = (deal.services ?? []).map((s) => s.supplierName).find((n) => !blank(n));
  return named ? named.trim() : null;
}

/** Russian plural: 1 турист, 2 туриста, 5 туристов. */
export function ruPlural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

const AZ_WEEKDAYS = ["bazar", "bazar ertəsi", "çərşənbə axşamı", "çərşənbə", "cümə axşamı", "cümə", "şənbə"];
const AZ_MONTHS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr"];

/**
 * "Четверг, 24 декабря" / "24 dekabr, cümə axşamı" / "Thursday 24 December".
 * Azerbaijani is spelled out here: many browsers have no az month names.
 */
export function deskDate(now: Date, locale: "ru" | "az" | "en"): string {
  if (locale === "az") return `${now.getDate()} ${AZ_MONTHS[now.getMonth()]}, ${AZ_WEEKDAYS[now.getDay()]}`;
  const text = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "ru-RU", { weekday: "long", day: "numeric", month: "long" }).format(now);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/* ---------- "Ждут ответа в WhatsApp" ---------- */

export interface DeskChat {
  id: string;
  matchingStatus: "UNMATCHED" | "MATCHED" | "AMBIGUOUS";
  customerId: string | null;
  canonicalPhone: string | null;
  remoteJid: string;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
  suppressed?: boolean;
}

/** Who works with a customer: manager ids of the customer's deals, and one deal of the viewer. */
export interface ChatOwners {
  managers: Map<string, Set<string>>;
  viewerDeal: Map<string, string>;
}

export function chatOwners(deals: Array<{ customerId?: string | null; managerId?: string | null; sequence: string; isCancelledDeal?: boolean; status?: string }>, viewerId: string): ChatOwners {
  const managers = new Map<string, Set<string>>();
  const viewerDeal = new Map<string, string>();
  for (const deal of deals) {
    if (!deal.customerId) continue;
    const set = managers.get(deal.customerId) ?? new Set<string>();
    if (deal.managerId) set.add(deal.managerId);
    managers.set(deal.customerId, set);
    if (deal.managerId === viewerId && !viewerDeal.has(deal.customerId) && !["CLOSED", "CANCELLED", "CANCELLED_CLOSED"].includes(deal.status ?? "")) {
      viewerDeal.set(deal.customerId, deal.sequence);
    }
  }
  return { managers, viewerDeal };
}

/**
 * Dialogs waiting for an answer: unread messages from the client, oldest
 * first. A sales manager gets the clients of their own deals and numbers no
 * manager works with yet (new, unknown or without a deal); clients whose
 * deals all belong to other managers are left to those managers.
 */
export function waitingChats(chats: DeskChat[], owners: ChatOwners, viewer: { id: string; role?: string }): DeskChat[] {
  const own = viewer.role === "SALES_MANAGER";
  return chats
    .filter((chat) => chat.unreadCount > 0 && !chat.suppressed)
    .filter((chat) => {
      if (!own || !chat.customerId) return true;
      const managers = owners.managers.get(chat.customerId);
      return !managers || managers.size === 0 || managers.has(viewer.id);
    })
    .sort((a, b) => (a.lastMessageAt ?? "").localeCompare(b.lastMessageAt ?? ""));
}

/** "+994557770018" → "+994 55 777 00 18". */
export function formatPhone(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("994")) {
    return `+994 ${digits.slice(3, 5)} ${digits.slice(5, 8)} ${digits.slice(8, 10)} ${digits.slice(10)}`;
  }
  return phone ? phone : "—";
}

/** How long the client has been waiting: "5 мин", "2 ч", "3 дн." (az: "5 dəq", "2 saat", "3 gün"). */
export function waitingFor(iso: string | null, now: Date, locale: "ru" | "az" | "en"): string {
  if (!iso) return "";
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60000));
  const unit = {
    ru: ["мин", "ч", "дн."],
    az: ["dəq", "saat", "gün"],
    en: ["min", "h", "d"],
  }[locale];
  if (minutes < 60) return `${Math.max(1, minutes)} ${unit[0]}`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} ${unit[1]}`;
  return `${Math.floor(minutes / (60 * 24))} ${unit[2]}`;
}
