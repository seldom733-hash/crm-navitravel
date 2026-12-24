import { groupByManager, visibleFor, waitingDialogs, type WaitingDialog } from "./whatsapp-waiting.service";

const conv = (id: string) => ({ id, canonicalPhone: `+99450000000${id.length}`, matchingStatus: "MATCHED" as const, customerId: null, lastMessagePreview: "hi" });
const at = (hhmm: string) => new Date(`2026-12-24T${hhmm}:00Z`);

describe("whatsapp waiting dialogs", () => {
  it("waits from the first client message after our last answer", () => {
    const res = waitingDialogs(
      [conv("a"), conv("b"), conv("c")],
      new Map([["a", at("09:10")], ["b", at("09:30")]]),
      [
        { conversationId: "a", occurredAt: at("09:00") },
        { conversationId: "a", occurredAt: at("09:20") },
        { conversationId: "a", occurredAt: at("09:25") },
        { conversationId: "b", occurredAt: at("09:15") },
        { conversationId: "c", occurredAt: at("08:00") },
      ],
    );
    expect(res.map((r) => [r.id, r.waitingSince.toISOString().slice(11, 16), r.messages])).toEqual([
      ["c", "08:00", 1],
      ["a", "09:20", 2],
    ]);
  });

  const item = (id: string, managerId: string | null, since: string): WaitingDialog => ({
    conversationId: id, phone: null, matchingStatus: "MATCHED", customerId: null, customerName: null, preview: null,
    waitingSince: since, messages: 1, managerId, managerName: managerId, dealSequence: null,
  });
  const items = [item("1", "m1", "2026-12-24T09:00:00Z"), item("2", "m2", "2026-12-24T08:00:00Z"), item("3", null, "2026-12-24T07:00:00Z"), item("4", "m1", "2026-12-24T06:00:00Z")];

  it("a sales manager sees own dialogs and those without a manager", () => {
    expect(visibleFor(items, { id: "m1", role: "SALES_MANAGER" }).map((i) => i.conversationId)).toEqual(["1", "3", "4"]);
    expect(visibleFor(items, { id: "d", role: "DIRECTOR" })).toHaveLength(4);
  });

  it("groups by manager, longest wait first", () => {
    expect(groupByManager(items).map((g) => [g.managerId, g.count, g.oldestSince.slice(11, 16)])).toEqual([
      ["m1", 2, "06:00"],
      [null, 1, "07:00"],
      ["m2", 1, "08:00"],
    ]);
  });
});
