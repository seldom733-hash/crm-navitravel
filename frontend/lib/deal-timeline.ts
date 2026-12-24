/**
 * Stage history of a deal card ("История этапов").
 *
 * A delivered service is not a finished deal: until the client and the
 * supplier are settled the last step reads "Услуга оказана, ждём расчётов"
 * and stays current. "Сделка закрыта" appears only when the deal is closed,
 * dated by the closing moment, not by the end of the trip.
 *
 * Titles and words are Russian keys, translated by dealText() in the card.
 */

export type StepTone = "done" | "current" | "todo";

export interface TimelineStep {
  title: string;
  code: string | null;
  date: string;
  tone: StepTone;
}

export interface TimelineDeal {
  sequence: string;
  status: string;
  requestCode?: string | null;
  orderCode?: string | null;
  bookingCode?: string | null;
  bookingStatus?: string | null;
  bookingCompletedAt?: string | null;
  closedAt?: string | null;
  trip?: { dateTo?: string | null } | null;
}

const CLOSED = new Set(["CLOSED", "CANCELLED_CLOSED"]);
const DELIVERED = new Set(["COMPLETED", ...CLOSED]);

function day(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("ru-RU");
}

export function dealTimeline(deal: TimelineDeal): TimelineStep[] {
  const steps: TimelineStep[] = [
    { title: "Заявка создана", code: deal.requestCode ?? null, date: deal.orderCode ? "Завершена" : "Текущий этап", tone: deal.orderCode ? "done" : "current" },
    {
      title: "Заказ создан",
      code: deal.orderCode ?? null,
      date: deal.bookingCode ? "Завершён" : deal.orderCode ? "Текущий этап" : "Ожидает",
      tone: deal.bookingCode ? "done" : deal.orderCode ? "current" : "todo",
    },
  ];
  const bookingDone = deal.bookingStatus === "COMPLETED";
  const delivered = DELIVERED.has(deal.status);
  steps.push({
    title: "Бронь",
    code: deal.bookingCode ?? "ожидает создания",
    date: bookingDone ? (day(deal.bookingCompletedAt) ?? "Завершена") : deal.bookingCode ? (delivered ? "Завершена" : "Текущий этап") : "Ожидает",
    tone: bookingDone || (deal.bookingCode && delivered) ? "done" : deal.bookingCode ? "current" : "todo",
  });
  if (deal.status === "COMPLETED") {
    steps.push({ title: "Услуга оказана, ждём расчётов", code: deal.sequence, date: "Текущий этап", tone: "current" });
  }
  if (CLOSED.has(deal.status)) {
    steps.push({ title: "Услуга оказана", code: deal.sequence, date: day(deal.bookingCompletedAt) ?? day(deal.trip?.dateTo) ?? "Завершена", tone: "done" });
    steps.push({ title: "Сделка закрыта", code: deal.sequence, date: day(deal.closedAt) ?? "Закрыта", tone: "done" });
  }
  return steps;
}
