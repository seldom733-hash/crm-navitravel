import { describe, expect, it } from "vitest";
import {
  formatPhone,
  waitingFor,
  awaitingPayment,
  blocksForRole,
  daysUntil,
  formatMoney,
  needsAttention,
  newRequests,
  supplierDebts,
  upcomingTrips,
  type DeskDeal,
} from "./dashboard";

const base: DeskDeal = {
  sequence: "00000000",
  stage: "BOOKING",
  status: "CONFIRMED",
  customerName: "Client",
  salesAmount: "1000.00",
  grossMargin: "100.00",
  clientDebt: "0.00",
  supplierDebt: "0.00",
  serviceDate: null,
  createdAt: "2026-12-01T10:00:00.000Z",
};
const deal = (patch: Partial<DeskDeal>): DeskDeal => ({ ...base, ...patch });
const NOW = new Date(2026, 11, 24, 10, 0, 0);

describe("work desk lists", () => {
  it("new requests: only REQUEST/NEW, newest first", () => {
    const rows = [
      deal({ sequence: "1", stage: "REQUEST", status: "NEW", createdAt: "2026-12-01T00:00:00Z" }),
      deal({ sequence: "2", stage: "REQUEST", status: "NEW", createdAt: "2026-12-05T00:00:00Z" }),
      deal({ sequence: "3", stage: "REQUEST", status: "CONFIRMED" }),
      deal({ sequence: "4", stage: "ORDER", status: "NEW" }),
    ];
    expect(newRequests(rows).map((d) => d.sequence)).toEqual(["2", "1"]);
  });

  it("awaiting payment: client debt > 0, nearest trip first, no cancelled deals", () => {
    const rows = [
      deal({ sequence: "a", clientDebt: "100", serviceDate: "2027-01-14T00:00:00Z" }),
      deal({ sequence: "b", clientDebt: "50", serviceDate: "2027-01-07T00:00:00Z" }),
      deal({ sequence: "c", clientDebt: "0" }),
      deal({ sequence: "d", clientDebt: "70", isCancelledDeal: true }),
      deal({ sequence: "e", clientDebt: "880", status: "COMPLETED", serviceDate: "2026-12-18T00:00:00Z" }),
    ];
    expect(awaitingPayment(rows).map((d) => d.sequence)).toEqual(["e", "b", "a"]);
  });

  it("supplier debts: supplier debt > 0", () => {
    expect(supplierDebts([deal({ sequence: "x", supplierDebt: "10" }), deal({ sequence: "y" })]).map((d) => d.sequence)).toEqual(["x"]);
  });

  it("upcoming trips: today .. +30 days, live deals only", () => {
    const rows = [
      deal({ sequence: "today", serviceDate: new Date(2026, 11, 24).toISOString() }),
      deal({ sequence: "past", serviceDate: new Date(2026, 11, 20).toISOString() }),
      deal({ sequence: "in10", serviceDate: new Date(2027, 0, 3).toISOString() }),
      deal({ sequence: "in40", serviceDate: new Date(2027, 1, 2).toISOString() }),
      deal({ sequence: "closed", status: "CLOSED", serviceDate: new Date(2027, 0, 2).toISOString() }),
      deal({ sequence: "done", status: "COMPLETED", serviceDate: new Date(2027, 0, 2).toISOString() }),
    ];
    expect(upcomingTrips(rows, NOW).map((d) => d.sequence)).toEqual(["today", "in10"]);
  });

  it("needs attention: negative margin, or delivered but not closable", () => {
    const rows = [
      deal({ sequence: "neg", grossMargin: "-90.00" }),
      deal({ sequence: "open", status: "COMPLETED", clientDebt: "880", supplierDebt: "1800" }),
      deal({ sequence: "fine", status: "COMPLETED" }),
      deal({ sequence: "cancel", grossMargin: "-5", status: "CANCELLED" }),
    ];
    expect(needsAttention(rows).map((i) => [i.deal.sequence, i.reason])).toEqual([["neg", "negativeMargin"], ["open", "notClosed"]]);
  });

  it("days until a date counts whole local days", () => {
    expect(daysUntil(new Date(2027, 0, 7).toISOString(), NOW)).toBe(14);
    expect(daysUntil(null, NOW)).toBeNull();
  });

  it("each role gets four lists; a manager starts with new requests", () => {
    for (const role of ["SALES_MANAGER", "SALES_HEAD", "FINANCE", "DIRECTOR", "ADMIN", "OPERATOR"]) expect(blocksForRole(role)).toHaveLength(4);
    expect(blocksForRole("SALES_MANAGER")[0]).toBe("new");
    expect(blocksForRole("FINANCE")).toContain("supplierDebt");
  });

  it("formats money with spaces and a real minus sign", () => {
    expect(formatMoney("18620.00")).toBe("18 620 AZN");
    expect(formatMoney("-90.00")).toBe("−90 AZN");
    expect(formatMoney("1240.5", "USD")).toBe("1 240,50 USD");
  });
});

describe("row labels", () => {
  it("uses service titles, skips the dash placeholder, and plural forms", async () => {
    const { serviceLabel, supplierLabel, ruPlural } = await import("./dashboard");
    const d = deal({ productTitle: "—", productType: "", services: [{ title: "Страховка" }, { title: "Трансфер", supplierName: "Coral" }] });
    expect(serviceLabel(d)).toBe("Страховка +1");
    expect(supplierLabel(d)).toBe("Coral");
    expect(serviceLabel(deal({ productTitle: "—", productType: "" }))).toBeNull();
    expect([1, 2, 5, 11, 22].map((n) => ruPlural(n, "турист", "туриста", "туристов"))).toEqual(["турист", "туриста", "туристов", "туристов", "туриста"]);
  });
});

describe("desk date", () => {
  it("spells Azerbaijani months itself", async () => {
    const { deskDate } = await import("./dashboard");
    expect(deskDate(new Date(2026, 11, 24), "az")).toBe("24 dekabr, cümə axşamı");
    expect(deskDate(new Date(2026, 11, 24), "ru")).toBe("Четверг, 24 декабря");
  });
});

describe("WhatsApp waiting labels", () => {
  it("formats phones and waiting time", () => {
    expect(formatPhone("+994557770018")).toBe("+994 55 777 00 18");
    expect(formatPhone(null)).toBe("—");
    const now = new Date("2026-12-24T12:00:00Z");
    expect(waitingFor("2026-12-24T11:48:00Z", now, "ru")).toBe("12 мин");
    expect(waitingFor("2026-12-24T09:00:00Z", now, "az")).toBe("3 saat");
    expect(waitingFor("2026-12-21T12:00:00Z", now, "ru")).toBe("3 дн.");
  });
});
