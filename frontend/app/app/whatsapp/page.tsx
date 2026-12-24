"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import NotificationStrip from "@/components/NotificationStrip";
import { useLocale, t, ti, LOCALE_TAGS, type Locale } from "@/lib/i18n";
import { useCan } from "@/lib/use-can";
import {
  bindWhatsAppConversationPhone,
  fetchWhatsAppSessions,
  sendWhatsAppMessage,
  uploadWhatsAppFile,
  whatsappMediaUrl,
  type WhatsAppConversationDetail,
  type WhatsAppConversationRow,
  type WhatsAppCustomerRef,
  type WhatsAppMatchingStatus,
  type WhatsAppSessionAccount,
  type WhatsAppTimelineItem,
  type WhatsAppUploadResult,
} from "@/lib/whatsapp";

/**
 * M3 §25 — операционный WhatsApp Inbox: 3 колонки.
 *  слева  — список диалогов (GET /whatsapp/conversations, фильтр §25,
 *           unread §18, mark-read при открытии);
 *  центр  — непрерывная история (GET .../messages, §14: inbound+outbound
 *           одной лентой) + composer через POST /whatsapp/messages;
 *  справа — контекст §13 + клиент/кандидаты + link-customer (§24/§25).
 */

type Filter = "ALL" | "UNMATCHED" | "MATCHED" | "AMBIGUOUS";
const FILTERS: readonly Filter[] = ["ALL", "UNMATCHED", "MATCHED", "AMBIGUOUS"];

function errMessage(err: unknown, locale: Locale): string {
  return err instanceof Error && err.message ? err.message : t("whatsapp.error", locale);
}

function fmtTime(iso: string | null | undefined, locale: Locale): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(LOCALE_TAGS[locale], {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function customerName(c: WhatsAppCustomerRef): string {
  return c.name || c.email;
}

function fmtBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** LID-адресация: canonicalPhone не разрешён — показываем lid-адрес диалога
 *  (§10): оператору нужен идентификатор собеседника, отправка идёт по нему же. */
function peerLabel(canonicalPhone: string | null, remoteJid: string): string {
  return canonicalPhone || remoteJid;
}

function badgeClass(status: WhatsAppMatchingStatus): string {
  if (status === "MATCHED") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (status === "AMBIGUOUS") return "border-amber-200 bg-amber-50 text-amber-700";
  return "border-line bg-panel text-ink/60";
}

function MatchingBadge({ status, locale }: { status: WhatsAppMatchingStatus; locale: Locale }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badgeClass(status)}`}>
      {t(`whatsapp.badge.${status}`, locale)}
    </span>
  );
}

/** M5: подпись номера в бейдже/фильтре (label, иначе короткий id). */
function accountLabel(accounts: WhatsAppSessionAccount[], id: string): string {
  const account = accounts.find((a) => a.id === id);
  if (account?.label) return account.label;
  return id.slice(0, 6);
}

export default function WhatsappInboxPage() {
  const locale = useLocale();
  const canSend = useCan("whatsapp.send");
  const canManage = useCan("whatsapp.manage");
  const canCreateRequest = useCan("order.edit_noncritical");

  const [rows, setRows] = useState<WhatsAppConversationRow[]>([]);
  const [filter, setFilter] = useState<Filter>("ALL");
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // M5: номера (для фильтра и бейджей); accountId="ALL" — все номера.
  const [accounts, setAccounts] = useState<WhatsAppSessionAccount[]>([]);
  const [accountId, setAccountId] = useState<string>("ALL");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WhatsAppConversationDetail | null>(null);
  const [timeline, setTimeline] = useState<WhatsAppTimelineItem[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);

  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [upload, setUpload] = useState<WhatsAppUploadResult | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkQuery, setLinkQuery] = useState("");
  const [linkResults, setLinkResults] = useState<WhatsAppCustomerRef[] | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkOk, setLinkOk] = useState<string | null>(null);

  // §10 LID→PN: ручной бинд номера к lid-диалогу («Привязать Lid к номеру»).
  const [bindOpen, setBindOpen] = useState(false);
  const [bindPhone, setBindPhone] = useState("");
  const [bindBusy, setBindBusy] = useState(false);
  const [bindError, setBindError] = useState<string | null>(null);
  const [bindOk, setBindOk] = useState<string | null>(null);

  const threadRef = useRef<HTMLDivElement | null>(null);

  const loadList = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (filter !== "ALL") params.set("matchingStatus", filter);
      if (accountId !== "ALL") params.set("accountId", accountId);
      const qs = params.toString() ? `?${params.toString()}` : "";
      const data = await api.get<WhatsAppConversationRow[]>(`/whatsapp/conversations${qs}`);
      setRows(data);
      setListError(null);
    } catch (err) {
      setListError(errMessage(err, locale));
    } finally {
      setListLoading(false);
    }
  }, [filter, accountId, locale]);

  // M5: номера для фильтра/бейджей (один раз; права whatsapp.read есть у инбокса).
  useEffect(() => {
    let stopped = false;
    void fetchWhatsAppSessions()
      .then((list) => {
        if (!stopped) setAccounts(list);
      })
      .catch(() => {
        /* без номеров фильтр просто не показывается */
      });
    return () => {
      stopped = true;
    };
  }, []);

  const loadThread = useCallback(
    async (id: string, opts?: { silent?: boolean }) => {
      const silent = opts?.silent === true;
      if (!silent) {
        setThreadLoading(true);
        setThreadError(null);
      }
      try {
        const [d, m] = await Promise.all([
          api.get<WhatsAppConversationDetail>(`/whatsapp/conversations/${id}`),
          api.get<WhatsAppTimelineItem[]>(`/whatsapp/conversations/${id}/messages`),
        ]);
        setDetail(d);
        setTimeline(m);
        if (d.unreadCount > 0) {
          // §18: открыли диалог → непрочитанные снимаются.
          await api.post(`/whatsapp/conversations/${id}/read`);
          setRows((prev) =>
            prev.map((row) =>
              row.id === id ? { ...row, unreadCount: 0, lastReadAt: new Date().toISOString() } : row,
            ),
          );
        }
      } catch (err) {
        if (!silent) setThreadError(errMessage(err, locale));
      } finally {
        if (!silent) setThreadLoading(false);
      }
    },
    [locale],
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  // §18: опрос списка/ленты (10 c), пропускается при скрытой вкладке.
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadList();
      if (selectedId) void loadThread(selectedId, { silent: true });
    }, 10_000);
    return () => clearInterval(timer);
  }, [loadList, loadThread, selectedId]);

  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [timeline]);

  const select = (id: string) => {
    setSelectedId(id);
    setText("");
    setSendError(null);
    setUpload(null);
    setLinkOpen(false);
    setLinkResults(null);
    setLinkError(null);
    setLinkOk(null);
    setBindOpen(false);
    setBindPhone("");
    setBindError(null);
    setBindOk(null);
    void loadThread(id);
  };

  // Opened from the work desk (/app/whatsapp?c=<conversation id>): show that
  // dialog at once, without searching the list.
  const openedFromLink = useRef(false);
  useEffect(() => {
    if (openedFromLink.current) return;
    openedFromLink.current = true;
    const id = new URLSearchParams(window.location.search).get("c");
    if (id) select(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleAttach(file: File) {
    setUploading(true);
    setSendError(null);
    try {
      setUpload(await uploadWhatsAppFile(file));
    } catch (err) {
      setSendError(errMessage(err, locale));
    } finally {
      setUploading(false);
    }
  }

  async function handleSend() {
    if (!detail) return;
    const body = text.trim();
    if (!body && !upload) {
      setSendError(t("whatsapp.need_text", locale));
      return;
    }
    if (uploading) return;
    setSending(true);
    setSendError(null);
    try {
      await sendWhatsAppMessage({
        conversationId: detail.id,
        text: body,
        customerId: detail.customerId,
        phone: detail.canonicalPhone,
        uploadId: upload?.uploadId ?? null,
      });
      setText("");
      setUpload(null);
      await Promise.all([loadThread(detail.id, { silent: true }), loadList()]);
    } catch (err) {
      setSendError(errMessage(err, locale));
    } finally {
      setSending(false);
    }
  }

  async function searchCustomers() {
    setLinkBusy(true);
    setLinkError(null);
    try {
      const results = await api.get<WhatsAppCustomerRef[]>(
        `/whatsapp/customer-search?search=${encodeURIComponent(linkQuery.trim())}`,
      );
      setLinkResults(results);
    } catch (err) {
      setLinkError(errMessage(err, locale));
    } finally {
      setLinkBusy(false);
    }
  }

  async function linkTo(customerId: string) {
    if (!detail) return;
    setLinkBusy(true);
    setLinkError(null);
    setLinkOk(null);
    try {
      const d = await api.post<WhatsAppConversationDetail>(
        `/whatsapp/conversations/${detail.id}/customer`,
        { customerId },
      );
      setDetail(d);
      setLinkOpen(false);
      setLinkResults(null);
      setLinkQuery("");
      setLinkOk(t("whatsapp.linked_ok", locale));
      await loadList();
    } catch (err) {
      setLinkError(errMessage(err, locale));
    } finally {
      setLinkBusy(false);
    }
  }

  // §10 LID→PN: бинд введённого номера к lid-диалогу; detail/list перезапрашиваются,
  // чтобы в списке и заголовке вместо lid-адреса высветился номер.
  async function bindPhoneSubmit() {
    if (!detail) return;
    const phone = bindPhone.trim();
    if (!phone) return;
    setBindBusy(true);
    setBindError(null);
    setBindOk(null);
    try {
      const d = await bindWhatsAppConversationPhone(detail.id, phone);
      setDetail(d);
      setBindOpen(false);
      setBindPhone("");
      setBindOk(t("whatsapp.bind_phone_done", locale));
      await loadList();
    } catch (err) {
      setBindError(errMessage(err, locale));
    } finally {
      setBindBusy(false);
    }
  }

  return (
    <div className="space-y-4 p-6">
      <NotificationStrip scope="whatsapp" />
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-ink">{t("whatsapp.title", locale)}</h1>
          <p className="text-xs text-ink/60">{t("whatsapp.subtitle", locale)}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadList();
            if (selectedId) void loadThread(selectedId, { silent: true });
          }}
          className="rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-medium text-ink/60 transition-colors hover:bg-panel"
        >
          {t("whatsapp.refresh", locale)}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[320px_minmax(0,1fr)_340px]">
        {/* ── Колонка 1: список диалогов ─────────────────────────────────── */}
        <aside className="flex flex-col overflow-hidden rounded-xl border border-line bg-white">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-ink/60">
              {t("whatsapp.list_title", locale)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2">
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  filter === f
                    ? "bg-brand text-white"
                    : "border border-line bg-white text-ink/60 hover:bg-panel"
                }`}
              >
                {t(f === "ALL" ? "whatsapp.filter.all" : `whatsapp.filter.${f}`, locale)}
              </button>
            ))}
            {/* M5: фильтр по номеру (только когда номеров больше одного). */}
            {accounts.length > 1 && (
              <select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="ml-auto max-w-[130px] rounded-lg border border-line bg-white px-2 py-1 text-[11px] font-medium text-ink/60"
                data-testid="account-filter"
              >
                <option value="ALL">{t("whatsapp.account.all", locale)}</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label ?? a.id.slice(0, 6)}
                    {a.archivedAt ? ` · ${t("wa_int.sessions.archived", locale)}` : ""}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="thin-scroll max-h-[70vh] min-h-[260px] overflow-y-auto divide-y divide-line">
            {listLoading && rows.length === 0 ? (
              /* §SKELETON-PARITY: реальные строки (:416-431) — прямые дети
                 контейнера `divide-y` (:389), `px-3 py-2.5`, две строки текста.
                 Раньше здесь были «пилюли» `h-12 rounded-lg`, которых в списке нет. */
              <>
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} className="px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="h-4 w-2/3 animate-pulse rounded bg-panel" />
                      <div className="h-3 w-10 shrink-0 animate-pulse rounded bg-panel" />
                    </div>
                    <div className="mt-1 h-3 w-1/3 animate-pulse rounded bg-panel" />
                  </div>
                ))}
              </>
            ) : listError ? (
              <div className="space-y-2 p-3 text-xs">
                <p className="text-red-600">{listError}</p>
                <button
                  type="button"
                  onClick={() => {
                    setListLoading(true);
                    void loadList();
                  }}
                  className="rounded-lg border border-line px-2.5 py-1 font-medium text-ink/60 hover:bg-panel"
                >
                  {t("whatsapp.refresh", locale)}
                </button>
              </div>
            ) : rows.length === 0 ? (
              <p className="p-4 text-center text-xs text-ink/60">{t("whatsapp.empty_list", locale)}</p>
            ) : (
              rows.map((row) => {
                const selected = row.id === selectedId;
                return (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => select(row.id)}
                    className={`w-full px-3 py-2.5 text-left transition-colors ${
                      selected ? "bg-brand/10" : "hover:bg-panel"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-ink">
                        {peerLabel(row.canonicalPhone, row.remoteJid)}
                      </span>
                      <span className="shrink-0 text-[10px] text-ink/60">
                        {fmtTime(row.lastMessageAt, locale)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <MatchingBadge status={row.matchingStatus} locale={locale} />
                      {row.suppressed && (
                        <span className="rounded-full border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-600">
                          STOP
                        </span>
                      )}
                      {/* M5: номер, с которого пришло/ушло сообщение. */}
                      {accounts.length > 1 && row.accountId && (
                        <span
                          title={accountLabel(accounts, row.accountId)}
                          className="max-w-[80px] truncate rounded-full border border-brand/20 bg-brand/10 px-1.5 py-0.5 text-[10px] font-semibold text-brand"
                          data-testid="conversation-account-badge"
                        >
                          {accountLabel(accounts, row.accountId)}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs text-ink/60">
                        {row.lastMessagePreview ?? "—"}
                      </span>
                      {row.unreadCount > 0 && (
                        <span
                          title={ti("whatsapp.unread_count", locale, { n: row.unreadCount })}
                          className="shrink-0 rounded-full bg-brand px-1.5 py-0.5 text-[10px] font-semibold text-white"
                        >
                          {row.unreadCount}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* ── Колонка 2: история + composer ──────────────────────────────── */}
        <section className="flex flex-col overflow-hidden rounded-xl border border-line bg-white">
          {!detail ? (
            <div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-1 p-6 text-center">
              <p className="text-sm font-medium text-ink/60">{t("whatsapp.no_selection", locale)}</p>
              <p className="text-xs text-ink/60">{t("whatsapp.no_selection_hint", locale)}</p>
            </div>
          ) : (
            <>
              <header className="flex items-center gap-3 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-ink">
                    {peerLabel(detail.canonicalPhone, detail.remoteJid)}
                  </div>
                  <div className="truncate text-[11px] text-ink/60">
                    {detail.customer ? [detail.customer.name, detail.customer.code].filter(Boolean).join(" · ") : t("whatsapp.customer.none", locale)}
                  </div>
                </div>
                <span className="ml-auto">
                  <MatchingBadge status={detail.matchingStatus} locale={locale} />
                </span>
              </header>

              {detail.suppressed && (
                <div className="border-b border-red-100 bg-red-50 px-4 py-2 text-xs font-medium text-red-600">
                  {t("whatsapp.suppressed", locale)}
                </div>
              )}

              {/* §10 LID→PN: бинд номера к lid-диалогу — только пока номер не разрешён. */}
              {detail.canonicalPhone === null && detail.remoteJid.endsWith("@lid") && (
                <div className="border-b border-line bg-amber-50 px-4 py-2">
                  {!bindOpen ? (
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setBindOpen(true);
                          setBindError(null);
                          setBindOk(null);
                        }}
                        disabled={!canManage}
                        className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-800 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {t("whatsapp.bind_phone", locale)}
                      </button>
                      {!canManage && (
                        <span className="text-[11px] text-amber-700">
                          {t("whatsapp.bind_phone_no_permission", locale)}
                        </span>
                      )}
                      {bindOk && <span className="text-[11px] font-medium text-emerald-700">{bindOk}</span>}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <input
                        value={bindPhone}
                        onChange={(e) => setBindPhone(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && bindPhone.trim() && !bindBusy) void bindPhoneSubmit();
                          if (e.key === "Escape") {
                            setBindOpen(false);
                            setBindPhone("");
                            setBindError(null);
                          }
                        }}
                        placeholder={t("whatsapp.bind_phone_placeholder", locale)}
                        className="min-w-0 flex-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs outline-none transition focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => void bindPhoneSubmit()}
                        disabled={bindBusy || bindPhone.trim() === ""}
                        className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {t("whatsapp.bind_phone_ok", locale)}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBindOpen(false);
                          setBindPhone("");
                          setBindError(null);
                        }}
                        className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-100"
                      >
                        {t("whatsapp.bind_phone_cancel", locale)}
                      </button>
                    </div>
                  )}
                  {bindError && <p className="mt-1 text-[11px] text-red-600">{bindError}</p>}
                </div>
              )}

              <div
                ref={threadRef}
                className="thin-scroll h-[46vh] min-h-[280px] space-y-2 overflow-y-auto bg-panel px-4 py-3"
              >
                {threadLoading && timeline.length === 0 ? (
                  /* §SKELETON-PARITY: реальные «пузыри» (:586-592) —
                     `max-w-[78%] rounded-2xl px-3 py-2`, исходящие прижаты вправо
                     (`justify-end`), фон контейнера `bg-panel`, поэтому заглушка
                     белая/голубая, а не `bg-panel` (была не видна). */
                  <>
                    {[0, 1, 2].map((i) => {
                      const outbound = i % 2 === 1;
                      return (
                        <div key={i} className={`flex ${outbound ? "justify-end" : "justify-start"}`}>
                          <div
                            className={`h-10 animate-pulse rounded-2xl ${outbound ? "w-1/2 bg-brand/70" : "w-2/3 border border-line bg-white"}`}
                          />
                        </div>
                      );
                    })}
                  </>
                ) : threadError ? (
                  <p className="text-xs text-red-600">{threadError}</p>
                ) : timeline.length === 0 ? (
                  <p className="pt-8 text-center text-xs text-ink/60">
                    {t("whatsapp.messages_empty", locale)}
                  </p>
                ) : (
                  timeline.map((item) => {
                    const outbound = item.direction === "OUTBOUND";
                    const failed = item.status !== null && item.status.startsWith("FAILED");
                    return (
                      <div key={item.id} className={`flex ${outbound ? "justify-end" : "justify-start"}`}>
                        <div
                          className={`max-w-[78%] rounded-2xl px-3 py-2 text-sm ${
                            outbound
                              ? "bg-brand text-white"
                              : "border border-line bg-white text-ink"
                          }`}
                        >
                          <div className="whitespace-pre-wrap break-words">
                            {item.body ?? (item.messageType !== "text" ? `[${item.messageType}]` : "")}
                          </div>
                          {item.hasMedia &&
                            (item.messageType === "audio" ||
                            (item.mediaMime?.startsWith("audio/") ?? false) ? (
                              <audio
                                data-testid="audio-player"
                                controls
                                preload="metadata"
                                className="mt-1 block w-full max-w-[240px]"
                                src={whatsappMediaUrl(item.origin, item.id)}
                              />
                            ) : (
                              <a
                                href={whatsappMediaUrl(item.origin, item.id)}
                                download
                                className={`mt-1 flex max-w-full items-center gap-2 rounded-lg border px-2 py-1 text-xs font-medium ${
                                  outbound
                                    ? "border-white/30 bg-white/15 text-white hover:bg-white/25"
                                    : "border-line bg-panel text-ink hover:bg-panel"
                                }`}
                              >
                                <span className="truncate">
                                  {item.mediaFilename ?? t("whatsapp.file", locale)}
                                </span>
                                {item.mediaSize !== null && (
                                  <span className="shrink-0 opacity-70">{fmtBytes(item.mediaSize)}</span>
                                )}
                              </a>
                            ))}
                          <div
                            className={`mt-1 flex flex-wrap items-center gap-2 text-[10px] ${
                              outbound ? "text-white" : "text-ink/60"
                            }`}
                          >
                            <span>{fmtTime(item.occurredAt, locale)}</span>
                            {outbound && item.status && (
                              <span className={failed ? "font-semibold text-red-200" : ""}>
                                {t(`whatsapp.outstatus.${item.status}`, locale)}
                              </span>
                            )}
                            {item.communicationCode && (
                              <span className="font-mono opacity-70">{item.communicationCode}</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="space-y-2 border-t border-line px-4 py-3">
                {sendError && <p className="text-xs text-red-600">{sendError}</p>}
                {upload && (
                  <div className="flex items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs">
                    <span className="truncate font-medium text-ink">{upload.filename}</span>
                    <span className="shrink-0 text-ink/60">{fmtBytes(upload.size)}</span>
                    <button
                      type="button"
                      onClick={() => setUpload(null)}
                      disabled={sending || uploading}
                      className="ml-auto shrink-0 rounded px-1 font-semibold text-ink/60 hover:text-ink/60 disabled:opacity-40"
                      title={t("whatsapp.attach_remove", locale)}
                    >
                      ×
                    </button>
                  </div>
                )}
                <input
                  ref={fileRef}
                  type="file"
                  className="hidden"
                  disabled={!canSend || detail.suppressed || sending || uploading}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void handleAttach(file);
                  }}
                />
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={!canSend || detail.suppressed || sending || uploading}
                    className="h-[44px] shrink-0 rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink/60 transition-colors hover:bg-panel disabled:cursor-not-allowed disabled:opacity-40"
                    title={t("whatsapp.attach", locale)}
                  >
                    {uploading ? t("whatsapp.attach_uploading", locale) : t("whatsapp.attach", locale)}
                  </button>
                  <textarea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        if (!sending && canSend && !detail.suppressed) void handleSend();
                      }
                    }}
                    rows={2}
                    maxLength={4000}
                    disabled={!canSend || detail.suppressed || sending}
                    placeholder={t("whatsapp.send_placeholder", locale)}
                    className="min-h-[44px] flex-1 resize-none rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-ink/60 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand disabled:cursor-not-allowed disabled:bg-panel"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    disabled={!canSend || detail.suppressed || sending || uploading || (text.trim() === "" && !upload)}
                    className="h-[44px] shrink-0 rounded-lg bg-brand px-4 text-sm font-semibold text-white transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {sending ? t("whatsapp.sending", locale) : t("whatsapp.send", locale)}
                  </button>
                </div>
                {!canSend && (
                  <p className="text-[11px] text-ink/60">{t("whatsapp.send_no_permission", locale)}</p>
                )}
              </div>
            </>
          )}
        </section>

        {/* ── Колонка 3: контекст, клиент, привязка ───────────────────────── */}
        <aside className="thin-scroll flex max-h-[70vh] min-h-[260px] flex-col gap-4 overflow-y-auto rounded-xl border border-line bg-white p-4">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink/60">
              {t("whatsapp.context.title", locale)}
            </h3>
            {detail?.context ? (
              <div className="mt-2 rounded-lg bg-panel p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase text-ink/60">
                    {t(`whatsapp.context.${detail.context.type}`, locale)}
                  </span>
                  <span className="truncate font-mono text-xs text-brand">{detail.context.code}</span>
                </div>
                {detail.context.status && (
                  <div className="mt-1 text-xs text-ink/60">{detail.context.status}</div>
                )}
              </div>
            ) : (
              <p className="mt-1 text-xs text-ink/60">{t("whatsapp.context.none", locale)}</p>
            )}
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink/60">
              {t("whatsapp.customer.title", locale)}
            </h3>
            {detail?.customer ? (
              <div className="mt-2 space-y-0.5 text-sm">
                <div className="font-medium text-ink">{detail.customer.name}</div>
                <div className="font-mono text-xs text-ink/60">{detail.customer.code}</div>
                <div className="text-xs text-ink/60">{detail.customer.email}</div>
                {canCreateRequest && (
                  <Link
                    href={`/app/requests/create?customerId=${encodeURIComponent(detail.customer.id)}&source=whatsapp`}
                    className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-dark"
                  >
                    ＋ {t("whatsapp.create_request", locale)}
                  </Link>
                )}
              </div>
            ) : (
              <p className="mt-1 text-xs text-ink/60">{t("whatsapp.customer.none", locale)}</p>
            )}
            {linkOk && <p className="mt-1 text-xs font-medium text-green-600">{linkOk}</p>}
          </div>

          {detail && detail.candidates.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-ink/60">
                {t("whatsapp.candidates.title", locale)}
              </h3>
              <div className="mt-2 space-y-2">
                {detail.candidates.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-ink">{c.name}</div>
                      <div className="truncate font-mono text-[11px] text-ink/60">{c.code}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void linkTo(c.id)}
                      disabled={!canManage || linkBusy}
                      className="shrink-0 rounded-md bg-brand px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {t("whatsapp.link", locale)}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {detail && !detail.customer && (
            <div>
              <button
                type="button"
                onClick={() => setLinkOpen((v) => !v)}
                disabled={!canManage}
                className="w-full rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-medium text-ink/60 transition-colors hover:bg-panel disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t("whatsapp.link_action", locale)}
              </button>
              {!canManage && (
                <p className="mt-1 text-[11px] text-ink/60">{t("whatsapp.link_no_permission", locale)}</p>
              )}
              {linkOpen && (
                <div className="mt-2 space-y-2">
                  <div className="flex gap-2">
                    <input
                      value={linkQuery}
                      onChange={(e) => setLinkQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && linkQuery.trim()) void searchCustomers();
                      }}
                      placeholder={t("whatsapp.link_search_placeholder", locale)}
                      className="min-w-0 flex-1 rounded-lg border border-line px-2.5 py-1.5 text-xs outline-none transition focus:border-brand focus:ring-2 focus:ring-brand"
                    />
                    <button
                      type="button"
                      onClick={() => void searchCustomers()}
                      disabled={linkBusy || linkQuery.trim() === ""}
                      className="shrink-0 rounded-lg bg-brand px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {t("whatsapp.link_search", locale)}
                    </button>
                  </div>
                  {linkError && <p className="text-xs text-red-600">{linkError}</p>}
                  {linkResults !== null &&
                    (linkResults.length === 0 ? (
                      <p className="text-xs text-ink/60">{t("whatsapp.link_none", locale)}</p>
                    ) : (
                      <div className="space-y-2">
                        {linkResults.map((c) => (
                          <div
                            key={c.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-ink">
                                {customerName(c) || c.email}
                              </div>
                              <div className="truncate font-mono text-[11px] text-ink/60">{c.code}</div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void linkTo(c.id)}
                              disabled={linkBusy}
                              className="shrink-0 rounded-md bg-brand px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {t("whatsapp.link", locale)}
                            </button>
                          </div>
                        ))}
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
