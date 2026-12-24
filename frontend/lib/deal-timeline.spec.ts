import { describe, expect, it } from "vitest";
import { dealTimeline, type TimelineDeal } from "./deal-timeline";

const deal = (patch: Partial<TimelineDeal>): TimelineDeal => ({
  sequence: "00000019",
  status: "CONFIRMED",
  requestCode: "REQ-1",
  orderCode: "ORD-1",
  bookingCode: "BKG-1",
  bookingStatus: "CONFIRMED",
  bookingCompletedAt: null,
  closedAt: null,
  trip: { dateTo: "2026-12-18T00:00:00.000Z" },
  ...patch,
});

describe("deal stage history", () => {
  it("a delivered but unsettled deal is not marked finished", () => {
    const steps = dealTimeline(deal({ status: "COMPLETED", bookingStatus: "COMPLETED", bookingCompletedAt: "2026-12-18T12:00:00.000Z" }));
    const titles = steps.map((s) => s.title);
    expect(titles).not.toContain("Сделка завершена");
    expect(titles).not.toContain("Сделка закрыта");
    expect(steps.at(-1)).toMatchObject({ title: "Услуга оказана, ждём расчётов", tone: "current" });
  });

  it("a closed deal ends with «Сделка закрыта» dated by the closing day", () => {
    const steps = dealTimeline(deal({ status: "CLOSED", bookingStatus: "COMPLETED", closedAt: "2026-12-22T09:00:00.000Z" }));
    expect(steps.slice(-2).map((s) => [s.title, s.tone])).toEqual([["Услуга оказана", "done"], ["Сделка закрыта", "done"]]);
    expect(steps.at(-1)!.date).toBe(new Date("2026-12-22T09:00:00.000Z").toLocaleDateString("ru-RU"));
  });

  it("an active booking is the current step, nothing after it", () => {
    const steps = dealTimeline(deal({}));
    expect(steps).toHaveLength(3);
    expect(steps[2]).toMatchObject({ title: "Бронь", tone: "current" });
  });

  it("a new request waits for the order and the booking", () => {
    const steps = dealTimeline(deal({ status: "NEW", orderCode: null, bookingCode: null, bookingStatus: null }));
    expect(steps.map((s) => s.tone)).toEqual(["current", "todo", "todo"]);
  });
});
