import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";

/**
 * Unanswered WhatsApp dialogs for the work desk.
 *
 * A dialog waits for an answer when the client wrote after our last answer.
 * An answer is a message sent from the CRM (any status but a permanent
 * failure) or a message written from the company phone itself (fromMe).
 * Read-only: it only queries the whatsapp tables and does not touch the
 * WhatsApp provider.
 *
 * Who answers: the manager of the client's latest open request (or of the
 * latest request at all). A dialog with an unknown number or a client
 * without requests has no manager yet.
 */

export interface WaitingDialog {
  conversationId: string;
  phone: string | null;
  matchingStatus: "UNMATCHED" | "MATCHED" | "AMBIGUOUS";
  customerId: string | null;
  customerName: string | null;
  preview: string | null;
  /** First client message after our last answer. */
  waitingSince: string;
  /** Client messages since our last answer. */
  messages: number;
  managerId: string | null;
  managerName: string | null;
  dealSequence: string | null;
}

export interface WaitingByManager {
  managerId: string | null;
  managerName: string | null;
  count: number;
  oldestSince: string;
}

export interface WaitingReport {
  total: number;
  oldestSince: string | null;
  byManager: WaitingByManager[];
  items: WaitingDialog[];
}

export interface WaitingViewer {
  id: string;
  role: string;
}

const CLOSED_REQUEST = ["REJECTED", "UNAVAILABLE", "EXPIRED", "CUSTOMER_PAYMENT_TIMEOUT", "CANCELLED_BY_CUSTOMER"];

export interface ConversationInput {
  id: string;
  canonicalPhone: string | null;
  matchingStatus: WaitingDialog["matchingStatus"];
  customerId: string | null;
  lastMessagePreview: string | null;
}

/** Pure core: dialogs whose last client message is newer than our last answer. */
export function waitingDialogs(
  conversations: ConversationInput[],
  lastAnswerAt: Map<string, Date>,
  clientMessages: Array<{ conversationId: string; occurredAt: Date }>,
): Array<ConversationInput & { waitingSince: Date; messages: number }> {
  const since = new Map<string, { first: Date; count: number }>();
  for (const msg of clientMessages) {
    const answered = lastAnswerAt.get(msg.conversationId);
    if (answered && msg.occurredAt <= answered) continue;
    const cur = since.get(msg.conversationId);
    if (!cur) since.set(msg.conversationId, { first: msg.occurredAt, count: 1 });
    else {
      cur.count += 1;
      if (msg.occurredAt < cur.first) cur.first = msg.occurredAt;
    }
  }
  return conversations
    .filter((c) => since.has(c.id))
    .map((c) => ({ ...c, waitingSince: since.get(c.id)!.first, messages: since.get(c.id)!.count }))
    .sort((a, b) => a.waitingSince.getTime() - b.waitingSince.getTime());
}

/** Sales manager: own dialogs and those nobody answers yet. Other roles: all. */
export function visibleFor<T extends { managerId: string | null }>(items: T[], viewer: WaitingViewer): T[] {
  if (viewer.role !== "SALES_MANAGER") return items;
  return items.filter((item) => item.managerId === null || item.managerId === viewer.id);
}

export function groupByManager(items: WaitingDialog[]): WaitingByManager[] {
  const groups = new Map<string, WaitingByManager>();
  for (const item of items) {
    const key = item.managerId ?? "";
    const cur = groups.get(key);
    if (!cur) groups.set(key, { managerId: item.managerId, managerName: item.managerName, count: 1, oldestSince: item.waitingSince });
    else {
      cur.count += 1;
      if (item.waitingSince < cur.oldestSince) cur.oldestSince = item.waitingSince;
    }
  }
  return [...groups.values()].sort((a, b) => a.oldestSince.localeCompare(b.oldestSince));
}

@Injectable()
export class WhatsAppWaitingService {
  constructor(private readonly prisma: PrismaService) {}

  async report(viewer: WaitingViewer): Promise<WaitingReport> {
    const suppressed = new Set((await this.prisma.whatsAppSuppression.findMany({ select: { canonicalPhone: true } })).map((s) => s.canonicalPhone));
    const conversations = (await this.prisma.whatsAppConversation.findMany({
      select: { id: true, canonicalPhone: true, matchingStatus: true, customerId: true, lastMessagePreview: true },
      orderBy: { lastMessageAt: "desc" },
      take: 1000,
    })).filter((c) => !c.canonicalPhone || !suppressed.has(c.canonicalPhone));
    const ids = conversations.map((c) => c.id);
    if (ids.length === 0) return { total: 0, oldestSince: null, byManager: [], items: [] };

    const [sent, fromPhone] = await Promise.all([
      this.prisma.whatsAppOutboundMessage.groupBy({
        by: ["conversationId"],
        where: { conversationId: { in: ids }, status: { not: "FAILED_PERMANENT" } },
        _max: { createdAt: true },
      }),
      this.prisma.whatsAppInboundMessage.groupBy({
        by: ["conversationId"],
        where: { conversationId: { in: ids }, fromMe: true },
        _max: { occurredAt: true },
      }),
    ]);
    const lastAnswerAt = new Map<string, Date>();
    const note = (id: string | null, at: Date | null | undefined) => {
      if (!id || !at) return;
      const cur = lastAnswerAt.get(id);
      if (!cur || at > cur) lastAnswerAt.set(id, at);
    };
    for (const row of sent) note(row.conversationId, row._max.createdAt);
    for (const row of fromPhone) note(row.conversationId, row._max.occurredAt);

    const clientMessages = (await this.prisma.whatsAppInboundMessage.findMany({
      where: { conversationId: { in: ids }, fromMe: false },
      select: { conversationId: true, occurredAt: true },
      orderBy: { occurredAt: "desc" },
      take: 5000,
    })).filter((m): m is { conversationId: string; occurredAt: Date } => Boolean(m.conversationId));

    const waiting = waitingDialogs(conversations as ConversationInput[], lastAnswerAt, clientMessages);
    const customerIds = [...new Set(waiting.map((w) => w.customerId).filter((id): id is string => Boolean(id)))];
    const [customers, requests] = customerIds.length === 0 ? [[], []] : await Promise.all([
      this.prisma.customer.findMany({ where: { id: { in: customerIds } }, select: { id: true, firstName: true, lastName: true, companyName: true } }),
      this.prisma.request.findMany({
        where: { customerId: { in: customerIds } },
        select: { customerId: true, assignedManagerId: true, commerceSequence: true, status: true, createdAt: true },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    const nameOf = new Map(customers.map((c) => [c.id, [c.firstName, c.lastName].filter(Boolean).join(" ") || c.companyName || null]));
    // Latest open request of the client, else the latest request at all.
    const responsible = new Map<string, { managerId: string | null; sequence: string }>();
    for (const customerId of customerIds) {
      const own = requests.filter((r) => r.customerId === customerId);
      const pick = own.find((r) => !CLOSED_REQUEST.includes(String(r.status))) ?? own[0];
      if (pick) responsible.set(customerId, { managerId: pick.assignedManagerId, sequence: pick.commerceSequence });
    }
    const managerIds = [...new Set([...responsible.values()].map((v) => v.managerId).filter((id): id is string => Boolean(id)))];
    const managers = managerIds.length === 0 ? [] : await this.prisma.user.findMany({ where: { id: { in: managerIds } }, select: { id: true, fullName: true, username: true } });
    const managerName = new Map(managers.map((m) => [m.id, m.fullName ?? m.username]));

    const items: WaitingDialog[] = waiting.map((w) => {
      const resp = w.customerId ? responsible.get(w.customerId) : undefined;
      const managerId = resp?.managerId ?? null;
      return {
        conversationId: w.id,
        phone: w.canonicalPhone,
        matchingStatus: w.matchingStatus,
        customerId: w.customerId,
        customerName: w.customerId ? nameOf.get(w.customerId) ?? null : null,
        preview: w.lastMessagePreview,
        waitingSince: w.waitingSince.toISOString(),
        messages: w.messages,
        managerId,
        managerName: managerId ? managerName.get(managerId) ?? null : null,
        dealSequence: resp?.sequence ?? null,
      };
    });
    const visible = visibleFor(items, viewer);
    return { total: visible.length, oldestSince: visible[0]?.waitingSince ?? null, byManager: groupByManager(visible), items: visible };
  }
}
