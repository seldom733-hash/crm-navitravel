"use client";

import { countryName } from "@/lib/country-name";
import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { formatPrice, useLocale } from "@/lib/i18n";
import { dealText, dealStatus } from "@/lib/deals-i18n";
import { api } from "@/lib/api";
import { dealsApi, type DealRow } from "@/lib/deals-api";
import { documentsApi, type DocumentListItem } from "@/lib/documents-api";
import CreatePaymentForm from "@/components/finance/CreatePaymentForm";
import CreateSupplierPaymentForm from "@/components/finance/CreateSupplierPaymentForm";
import { sendWhatsAppMessage, uploadWhatsAppFile, whatsappMediaUrl, type WhatsAppConversationRow, type WhatsAppTimelineItem, type WhatsAppUploadResult } from "@/lib/whatsapp";
import OperationalNotes from "@/components/OperationalNotes";
import { useCurrentUser } from "@/lib/use-user";
import DateTextInput from "@/components/forms/DateTextInput";

const TABS = [
  ["overview", "Общая информация"], ["services", "Услуги и расчёты"], ["client", "Платежи клиента"],
  ["supplier", "Расчёты с поставщиком"], ["penalties", "Штрафы и возвраты"], ["docs", "Документы"],
  ["communications", "Коммуникации"], ["history", "История изменений"],
] as const;
type Tab = (typeof TABS)[number][0];

function money(value: string | null | undefined, currency: string) { return formatPrice(value ?? "0", currency, "ru") ?? value ?? "0"; }
function statusRu(status: string) {
  const map: Record<string, string> = { NEW: "Новая", CHECKING: "Проверка", WAITING_FOR_DATA: "Ждём данные", PROBLEM: "Проблема", SUSPENDED: "Приостановлен", READY_TO_CLOSE: "Готов к закрытию", PARTIALLY_FULFILLED: "Частично исполнен", CONFIRMED: "Подтверждён", PRICE_CHANGED: "Цена изменена", CUSTOMER_ACCEPTED: "Клиент подтвердил", CONVERTED: "Конвертирован в заказ", REJECTED: "Отклонён", UNAVAILABLE: "Недоступен", EXPIRED: "Истёк", CANCELLED_BY_CUSTOMER: "Клиент отказался", SUPPLIER_TIMEOUT: "Поставщик не ответил", CUSTOMER_PAYMENT_TIMEOUT: "Клиент не оплатил", IN_PROCESSING: "В работе", READY_FOR_BOOKING: "Готова к брони", WAITING_FOR_FIRST_PAYMENT: "Ожидаем первую оплату", SENT_TO_BOOKING: "На бронировании", FULFILLED: "Завершён", COMPLETED: "Завершён", CANCELLED: "Отменён", CANCELLATION_REQUESTED: "Отмена запрошена", CANCELLATION_APPROVED: "Отмена согласована", PENDING: "Ожидает", CAPTURED: "Получен", PAID: "Оплачен", REQUESTED: "Отправлен на согласование", APPROVED: "Подтверждён", PROCESSED: "Исполнен", PLANNED: "План", DUE: "К оплате", OVERDUE: "Просрочен", REFUNDED: "Возвращён", PARTIALLY_REFUNDED: "Частичный возврат", FAILED: "Ошибка" };
  return map[status] ?? status;
}
function statusTone(status: string) {
  if (/CANCEL|REJECT|FAIL/.test(status)) return "border-rose-200 bg-rose-50 text-rose-700";
  if (/PAID|CONFIRM|COMPLETED|FULFILLED/.test(status)) return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (/PARTIAL|PENDING|SENT/.test(status)) return "border-amber-200 bg-amber-50 text-amber-700";
  return "border-[#d9e6e1] bg-[#f2faf7] text-[#0f6b5f]";
}
const ACTION_LABELS: Record<string, string> = {
  process: "Принять в работу", markWaitingData: "Ждём данные", resumeProcessing: "Вернуть в работу",
  confirm: "Подтвердить заказ", waitFirstPayment: "Ожидаем оплату", send: "Отправить на бронь", complete: "Завершить",
  close: "Закрыть", requestCancellation: "Инициировать отмену", approveCancellation: "Согласовать отмену", rejectCancellation: "Отклонить отмену", cancel: "Отменить заказ", problem: "Проблема", suspend: "Приостановить",
  returnToRequest: "Вернуть в заявку", reopen: "Вернуть в работу",
};
const REQUEST_ACTION_LABELS: Record<string, string> = {
  confirmPrice: "Подтвердить цену", proposePrice: "Изменить цену", reject: "Отклонить заявку",
  unavailable: "Нет в наличии", customerAccept: "Клиент принял", customerDecline: "Клиент отказался",
  convert: "Конвертировать в заказ",
};
const BOOKING_ACTION_LABELS: Record<string, string> = {
  prepare: "Подготовить запрос", send: "Отправить на бронь", requestClarification: "Запросить уточнение",
  resume: "Вернуть в работу", confirm: "Подтвердить бронь", reject: "Отклонить бронь",
  service: "Начать обслуживание", requestChange: "Запросить изменение", resolveChange: "Согласовать изменение",
  requestCancellation: "Запросить отмену", complete: "Завершить бронь", cancel: "Отменить бронь",
  problem: "Проблема с бронью", returnToOrder: "Вернуть в заказ",
};

export default function DealDetailPage() {
  const user = useCurrentUser();
  const locale = useLocale();
  const canConfirmClientPayments = Boolean(user?.permissions.includes("finance.payment.manage"));
  const canConfirmSupplierPayments = Boolean(user?.permissions.includes("finance.supplier_payment.confirm"));
  const canManageSupplierPayments = Boolean(user?.permissions.includes("finance.supplier_payout.manage"));
  const canApproveRefunds = Boolean(user?.permissions.includes("finance.refund.approve"));
  const canExecuteRefunds = Boolean(user?.permissions.includes("finance.refund.execute"));
  const canDeletePayments = Boolean(user?.permissions.includes("finance.payment.delete"));
  const canDeleteRefunds = Boolean(user?.permissions.includes("finance.refund.delete"));
  const canEditServiceAmounts = Boolean(user?.permissions.includes("finance.deal.amounts.write"));
  const params = useParams<{ sequence: string }>();
  const sequence = params.sequence;
  const [deal, setDeal] = useState<DealRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [availableActions, setAvailableActions] = useState<string[]>([]);
  const [actionBusy, setActionBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [requestActions, setRequestActions] = useState<Record<string, boolean>>({});
  const [bookingActions, setBookingActions] = useState<string[]>([]);
  const [requestTravelers, setRequestTravelers] = useState<Array<{ id: string; position: number; firstName: string; lastName: string; birthDate: string }>>([]);
  const [orderTravelers, setOrderTravelers] = useState<Array<{ id: string; firstName: string; lastName: string; birthDate: string | null; citizenship: string | null; passportSeries: string | null; passportNumber: string | null; passportExpiry: string | null; dataCompleteness: string }>>([]);
  const [orderFinalConfirmedAt, setOrderFinalConfirmedAt] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [editOpen, setEditOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [amountEdit, setAmountEdit] = useState<DealRow["services"][number] | null>(null);
  const [writeOffOpen, setWriteOffOpen] = useState(false);
  const [debtWriteOffOpen, setDebtWriteOffOpen] = useState(false);
  const [cancelRequestOpen, setCancelRequestOpen] = useState(false);
  const [clientDebtWriteOffOpen, setClientDebtWriteOffOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [supplierPaymentOpen, setSupplierPaymentOpen] = useState(false);
  const [editingClientPayment, setEditingClientPayment] = useState<any | null>(null);
  const [editingPayout, setEditingPayout] = useState<any | null>(null);
  const [editingRefund, setEditingRefund] = useState<any | null>(null);
  const [refundOpen, setRefundOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    dealsApi.bySequence(sequence).then((row) => { if (alive) setDeal(row); }).catch((e) => { if (alive) setError((e as Error).message); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [sequence, reload]);

  useEffect(() => {
    if (!deal?.orderId) { setAvailableActions([]); return; }
    let alive = true;
    api.get<{ availableActions?: string[]; travelers?: typeof orderTravelers; finalConfirmedAt?: string | null }>(`/orders/${deal.orderId}`)
      .then((order) => { if (alive) { setAvailableActions(order.availableActions ?? []); setOrderTravelers(order.travelers ?? []); setOrderFinalConfirmedAt(order.finalConfirmedAt ?? null); } })
      .catch(() => { if (alive) { setAvailableActions([]); setOrderTravelers([]); setOrderFinalConfirmedAt(null); } });
    api.get<typeof orderTravelers>(`/orders/${deal.orderId}/travelers`)
      .then((rows) => { if (alive && Array.isArray(rows)) setOrderTravelers(rows); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [deal?.orderId, reload]);

  useEffect(() => {
    if (!deal?.requestId) { setRequestActions({}); return; }
    let alive = true;
    api.get<{ availableActions?: Record<string, boolean>; travelers?: typeof requestTravelers }>(`/requests/${deal.requestId}`)
      .then((request) => { if (alive) { setRequestActions(request.availableActions ?? {}); setRequestTravelers(request.travelers ?? []); } })
      .catch(() => { if (alive) { setRequestActions({}); setRequestTravelers([]); } });
    return () => { alive = false; };
  }, [deal?.requestId, reload]);

  useEffect(() => {
    if (!deal?.bookingId) { setBookingActions([]); return; }
    let alive = true;
    api.get<{ availableActions?: string[] }>(`/bookings/${deal.bookingId}`)
      .then((booking) => { if (alive) setBookingActions(booking.availableActions ?? []); })
      .catch(() => { if (alive) setBookingActions([]); });
    return () => { alive = false; };
  }, [deal?.bookingId, reload]);

  async function approveRefund(code: string) {
    setActionBusy(`refund-approve-${code}`); setActionError("");
    try { await api.post(`/finance/refunds/${code}/approve`); setReload((v) => v + 1); }
    catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function processRefund(code: string) {
    setActionBusy(`refund-process-${code}`); setActionError("");
    try { await api.post(`/finance/refunds/${code}/process`); setReload((v) => v + 1); }
    catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function confirmClientPayment(code: string) {
    setActionBusy(`client-payment-${code}`); setActionError("");
    try { await api.post(`/finance/payments/${code}/confirm`); setReload((v) => v + 1); }
    catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function confirmSupplierPayment(code: string) {
    setActionBusy(`supplier-payment-${code}`); setActionError("");
    try { await api.post(`/finance/supplier-payments/${code}/confirm`); setReload((v) => v + 1); }
    catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function deleteClientPayment(code: string) {
    if (!window.confirm(`Удалить платёж ${code}?`)) return;
    setActionBusy(`delete-payment-${code}`); setActionError("");
    try { await api.del(`/finance/payments/${code}`); setReload((v) => v + 1); }
    catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function deleteSupplierPayment(code: string) {
    if (!window.confirm(`Удалить платёж поставщику ${code}?`)) return;
    setActionBusy(`delete-supplier-payment-${code}`); setActionError("");
    try { await api.del(`/finance/supplier-payments/${code}`); setReload((v) => v + 1); }
    catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function deleteClientRefund(code: string) {
    if (!window.confirm(`Удалить возврат ${code}?`)) return;
    setActionBusy(`delete-refund-${code}`); setActionError("");
    try { await api.del(`/finance/refunds/${code}`); setReload((v) => v + 1); }
    catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function confirmPendingPayment() {
    const payment = deal?.payments?.find((p) => p.status === "PENDING");
    if (!payment) return;
    setActionBusy("confirm-payment"); setActionError("");
    try {
      await api.post(`/finance/payments/${payment.code}/confirm`, {});
      setReload((v) => v + 1);
    } catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function undoLastAction() {
    if (!deal) return;
    const bookingUndo = deal.stage === "BOOKING" && deal.status !== "NEW" && deal.bookingId;
    const orderUndo = deal.stage === "ORDER" && deal.status !== "NEW" && deal.orderId;
    if (!bookingUndo && !orderUndo) return;
    if (!window.confirm("Вернуть последнее действие?")) return;
    setActionBusy("undo"); setActionError("");
    try {
      if (bookingUndo) await api.post(`/bookings/${deal.bookingId}/undo`);
      else await api.post(`/orders/${deal.orderId}/undo`);
      setReload((v) => v + 1);
    } catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function runAction(action: string) {
    if (!deal?.orderId) return;
    if (action === "requestCancellation") { setCancelRequestOpen(true); return; }
    setActionBusy(action); setActionError("");
    try {
      await api.patch(`/orders/${deal.orderId}`, { action });
      setReload((v) => v + 1);
    } catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function finalConfirm() {
    if (!deal?.orderId) return;
    setActionBusy("final-confirm"); setActionError("");
    try {
      await api.post(`/orders/${deal.orderId}/final-confirm`, {});
      setReload((v) => v + 1);
    } catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function runRequestAction(action: string) {
    if (!deal?.requestId) return;
    setActionBusy(action); setActionError("");
    try {
      const body = action === "proposePrice" ? { price: Number(window.prompt("Новая цена") ?? 0) } : {};
      await api.post(`/requests/${deal.requestId}/${action === "proposePrice" ? "propose-price" : action === "confirmPrice" ? "confirm-price" : action === "customerAccept" ? "customer-accept" : action === "customerDecline" ? "customer-decline" : action === "convert" ? "convert" : action}`, body);
      setReload((v) => v + 1);
    } catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function runBookingAction(action: string) {
    if (!deal?.bookingId) return;
    setActionBusy(action); setActionError("");
    try {
      await api.patch(`/bookings/${deal.bookingId}`, { action });
      setReload((v) => v + 1);
    } catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
  }

  async function cancelDeal() {
    if (!deal) return;
    if (deal.stage === "REQUEST") {
      const reason = window.prompt("Причина отмены заявки");
      if (reason === null) return;
      setActionBusy("cancel-deal"); setActionError("");
      try {
        await api.post(`/requests/${deal.requestId}/cancel`, { reason });
        setReload((v) => v + 1);
      } catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
      return;
    }
    if (deal.stage === "BOOKING" && deal.bookingId) {
      const reason = window.prompt("Причина отмены брони");
      if (reason === null) return;
      setActionBusy("cancel-deal"); setActionError("");
      try {
        await api.patch(`/bookings/${deal.bookingId}`, { action: "cancel", reason });
        setReload((v) => v + 1);
      } catch (e) { setActionError((e as Error).message); } finally { setActionBusy(""); }
      return;
    }
    if (!deal.orderId) return;
    setCancelRequestOpen(true);
  }

  if (loading) return <div className="p-8 text-sm text-[#667085]">{dealText(locale, "Загрузка сделки…")}</div>;
  if (error || !deal) return <div className="p-8 text-sm text-rose-600">Сделка не найдена: {error}</div>;

  const cancelled = /CANCEL|REJECT/.test(deal.status);
  const financialLocked = deal.status === "CLOSED";
  const clientPayable = Boolean(deal.orderId) && !financialLocked;
  const supplierPayable = Boolean(deal.orderId) && !financialLocked;
  const refundable = Number(deal.clientReceived) > 0 && !cancelled;
  const readOnly = user?.role === "SALES_MANAGER" && deal.managerId !== user.id;
  const effectiveRequestActions = readOnly ? {} : requestActions;
  const effectiveBookingActions = (() => {
    if (readOnly || deal.stage !== "BOOKING") return [];
    let list = bookingActions.filter(
      (action) => !["prepare", "requestClarification", "problem"].includes(action),
    );
    if (["COMPLETED", "CANCELLED"].includes(deal.status)) {
      list = list.filter((action) => !["returnToOrder", "requestCancellation"].includes(action));
    }
    if (list.includes("returnToOrder") || list.includes("requestCancellation")) {
      list = list.filter((action) => action !== "cancel");
    }
    return list;
  })();
  // A recognised client penalty is retained by the company; only the money
  // above the service price and above that penalty is still refundable.
  const clientRefundDue = deal.isCancelledDeal
    ? Math.max(0, Number(deal.clientReceived) - Number(deal.clientRefundTotal) - Number(deal.clientPenalty))
    : Math.max(0, Number(deal.clientReceived) - Number(deal.clientRefundTotal) - Number(deal.salesAmount));
  const hasOutstandingDebt = Number(deal.clientDebt) > 0 || Number(deal.supplierDebt) > 0 || clientRefundDue > 0;
  const daysToService = deal.trip.dateFrom
    ? Math.ceil((new Date(deal.trip.dateFrom).getTime() - Date.now()) / 86_400_000)
    : null;
  const servicePaymentRisk = daysToService != null && daysToService >= 0 && daysToService <= 7 && hasOutstandingDebt;
  const serviceEndIso = deal.trip.dateTo ? String(deal.trip.dateTo).slice(0, 10) : deal.serviceDate ? String(deal.serviceDate).slice(0, 10) : null;
  const todayIso = new Date().toISOString().slice(0, 10);
  const isCancellationApproved = deal.status === "CANCELLATION_APPROVED";
  const canCloseDeal = Boolean(user?.permissions.includes("order.close"));
  const canReopenDeal = Boolean(user?.permissions.includes("order.cancel"));
  const canCancelDeal = Boolean(user?.permissions.includes("order.cancel"));
  const pendingPayment = deal.payments?.find((p) => p.status === "PENDING");
  const canManagePayments = Boolean(user?.permissions.includes("finance.payment.manage"));
  const canConfirmPayment = canManagePayments && Boolean(pendingPayment);
  const closeBlockedByServiceDate = Boolean(serviceEndIso && !["CANCELLED", "CANCELLATION_APPROVED"].includes(deal.status) && serviceEndIso >= todayIso);
  const effectiveOrderActions = readOnly || deal.stage === "BOOKING" ? [] : availableActions.filter((a) => {
    if (["FULFILLED", "CLOSED", "CANCELLED"].includes(deal.status) && a === "returnToRequest") return false;
    if (isCancellationApproved && ["cancel", "close", "reopen"].includes(a)) return false;
    return !(a === "close" && (hasOutstandingDebt || closeBlockedByServiceDate));
  });
  // CRM: explicit close checklist — a deal closes only after the service has
  // ended and every client and supplier debt is settled (same guards as the
  // backend: assertServicePeriodEnded + assertOrderDebtsCleared).
  const showClosePanel = Boolean(deal.orderId) && ["FULFILLED", "READY_TO_CLOSE", "CLOSED"].includes(deal.orderStatus ?? "")
    || (Boolean(deal.bookingId) && !["CANCELLED", "CANCELLATION_APPROVED"].includes(deal.status) && deal.orderStatus !== "CANCELLED");
  const serviceDelivered = ["FULFILLED", "READY_TO_CLOSE", "CLOSED"].includes(deal.orderStatus ?? "") || deal.bookingStatus === "COMPLETED";
  const serviceEndLabel = serviceEndIso ? new Date(`${serviceEndIso}T00:00:00`).toLocaleDateString("ru-RU") : "—";
  const closeChecklist = [
    { key: "delivered", ok: serviceDelivered, label: "Бронь завершена, услуга оказана", detail: serviceDelivered ? "" : dealText(locale, "Завершите бронь после окончания поездки") },
    { key: "ended", ok: !closeBlockedByServiceDate, label: "Дата окончания услуги прошла", detail: `${dealText(locale, "Окончание услуги")}: ${serviceEndLabel}` },
    { key: "client", ok: Number(deal.clientDebt) <= 0 && clientRefundDue <= 0, label: "Клиент рассчитался полностью", detail: Number(deal.clientDebt) > 0 ? `${dealText(locale, "Долг клиента")}: ${money(deal.clientDebt, deal.currency)}` : clientRefundDue > 0 ? `${dealText(locale, "Возврат клиенту")}: ${money(String(clientRefundDue), deal.currency)}` : "" },
    { key: "supplier", ok: Number(deal.supplierDebt) <= 0, label: "Поставщику оплачено полностью", detail: Number(deal.supplierDebt) > 0 ? `${dealText(locale, "Долг перед поставщиком")}: ${money(deal.supplierDebt, deal.currency)}` : "" },
  ];
  const closeReady = closeChecklist.every((item) => item.ok) && ["FULFILLED", "READY_TO_CLOSE"].includes(deal.orderStatus ?? "");
  const multiService = deal.services.length > 1;
  const stage = ["BOOKING", "COMPLETED", "CLOSED"].includes(deal.stage) ? 2 : deal.stage === "ORDER" ? 1 : 0;
  const needsTravelerData = Boolean(deal.orderId) && (deal.travelerCount ?? 0) > 0 && (orderTravelers.length === 0 || orderTravelers.some((t) => t.dataCompleteness !== "COMPLETE")) && ["IN_PROCESSING", "WAITING_FOR_DATA"].includes(deal.status);
  const dateFrom = deal.trip.dateFrom ? new Date(deal.trip.dateFrom).toLocaleDateString("ru-RU") : deal.serviceDate ? new Date(deal.serviceDate).toLocaleDateString("ru-RU") : "—";
  const dateTo = deal.trip.dateTo ? new Date(deal.trip.dateTo).toLocaleDateString("ru-RU") : "—";

  return (
    <div className="min-h-screen bg-[#f6f4ef] pb-8 font-sans">
      <div className="border-b border-[#e5e2da] bg-white px-4 py-3 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="mb-1 flex items-center gap-1 text-[11px] text-[#98a2b3]"><Link href="/app/finance/deals" className="hover:text-[#0f6b5f]">{dealText(locale, "Финансы")}</Link><span>/</span><Link href="/app/finance/deals" className="hover:text-[#0f6b5f]">{dealText(locale, "Реестр сделок")}</Link><span>/</span><span className="text-[#667085]">{dealText(locale, "Сделка №")} {deal.sequence}</span></div>
            <div className="flex flex-wrap items-center gap-3">
              <Link href="/app/finance/deals" className="text-lg text-[#667085]">‹</Link>
              <h1 style={{ fontFamily: "var(--font-body), Manrope, sans-serif" }} className="font-sans text-[24px] font-semibold tracking-tight text-[#101828]">{dealText(locale, "Сделка №")} {deal.sequence}</h1>
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">{dealText(locale, "Стадия:")} {dealText(locale, deal.stageLabel)}</span>
              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusTone(deal.status)}`}>{dealStatus(locale, deal.status)}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/app/finance/deals" className="rounded-lg border border-[#e5e2da] bg-white px-3 py-2 text-xs font-medium text-[#344054]">‹ {dealText(locale, "К списку")}</Link>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-[#667085]">
          <span className="rounded-full bg-[#f2faf7] px-2 py-1 font-mono text-[#0f6b5f]">{dealText(locale, "Заявка")} · {deal.requestCode}</span>
          <span className="rounded-full bg-[#f2faf7] px-2 py-1 font-mono text-[#0f6b5f]">{dealText(locale, "Заказ")} · {deal.orderCode ?? dealText(locale, "не создан")}</span>
          <span className="rounded-full bg-[#f2faf7] px-2 py-1 font-mono text-[#0f6b5f]">{dealText(locale, "Бронь")} · {deal.bookingCode ?? dealText(locale, "не создана")}</span>
          <span className="ml-auto">{dealText(locale, "Создано:")} {new Date(deal.createdAt).toLocaleString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU")}</span>
          <span>{dealText(locale, "Менеджер:")} {deal.manager ?? "—"}</span>
        </div>
      </div>

      <div className="p-4 lg:p-6">
        {readOnly && <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">{dealText(locale, "Карточка другого менеджера — только просмотр. Действия и редактирование недоступны.")}</div>}
        <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_300px]">
          <div className="space-y-4">
            <div className="flex flex-col gap-2 md:flex-row">
              <FlowStep title={dealText(locale, "Заявка")} code={deal.requestCode} state={stage === 0 ? "current" : "done"} detail={new Date(deal.createdAt).toLocaleString("ru-RU")} />
              <Arrow />
              <FlowStep title={stage === 1 ? dealText(locale, "Заказ (текущий этап)") : dealText(locale, "Заказ")} code={deal.orderCode} state={stage === 1 ? "current" : stage > 1 ? "done" : "todo"} detail={deal.orderCode ? `${money(deal.salesAmount, deal.currency)} · ${dealStatus(locale, deal.status)}` : dealText(locale, "Не создан")} />
              <Arrow />
              <FlowStep title={dealText(locale, "Бронь")} code={deal.bookingCode} state={stage === 2 ? "current" : "todo"} detail={deal.bookingCode ? dealStatus(locale, deal.status) : "Не создана"} />
            </div>

            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
              <InfoCard title={dealText(locale, "Клиент")} icon="👤" action={<button type="button" onClick={() => setEditOpen(true)} className="text-[#0f6b5f]" title={dealText(locale, "Редактировать")}>✎</button>}>
                <div className="text-sm font-semibold text-[#101828]">{deal.customerName}</div>
                <div className="mt-1 text-[11px] text-[#667085]">{deal.customerPhone ?? "—"}</div>
                <div className="text-[11px] text-[#667085]">{deal.customerEmail ?? "—"}</div>
              </InfoCard>
              <InfoCard title={dealText(locale, "Параметры поездки")} icon="▦" action={<button type="button" onClick={() => setEditOpen(true)} className="text-[#0f6b5f]" title={dealText(locale, "Редактировать")}>✎</button>}>
                <div className="flex justify-between text-[11px]"><span className="text-[#98a2b3]">{dealText(locale, "Страна")}</span><span className="font-medium text-[#344054]">{countryName(deal.trip.country, locale)}</span></div>
                <div className="flex justify-between text-[11px]"><span className="text-[#98a2b3]">{dealText(locale, "Даты")}</span><span className="font-medium text-[#344054]">{dateFrom} — {dateTo}</span></div>
                <div className="flex justify-between text-[11px]"><span className="text-[#98a2b3]">{dealText(locale, "Туристы")}</span><span className="font-medium text-[#344054]">{deal.travelerCount ?? "—"} {dealText(locale, "чел.")} ({deal.trip.adults ?? "—"} {dealText(locale, "взр.")}, {deal.trip.children ?? 0} {dealText(locale, "дет.")})</span></div>
              </InfoCard>
              <InfoCard title={dealText(locale, "Источник / канал")} icon="◈" action={<span className="text-ink/60">✎</span>}>
                <div className="flex justify-between text-[11px]"><span className="text-[#98a2b3]">{dealText(locale, "Канал")}</span><span className="max-w-[55%] text-right font-medium text-[#344054]">{dealText(locale, deal.channel ?? "—")}</span></div>
                <div className="flex justify-between text-[11px]"><span className="text-[#98a2b3]">{dealText(locale, "Менеджер")}</span><span className="font-medium text-[#344054]">{deal.manager ?? "—"}</span></div>
                <div className="flex justify-between text-[11px]"><span className="text-[#98a2b3]">{dealText(locale, "Поставщик")}</span><span className="font-medium text-[#344054]">{deal.supplierName ?? deal.supplierCode ?? "—"}</span></div>
              </InfoCard>
              <div className="rounded-xl border border-[#cfe5dc] bg-[#eef8f3] p-3 shadow-sm">
                <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-[#0f6b5f]"><span>◔</span>{dealText(locale, "Финансовый результат")}</div>
                <FinRow label="Сумма продажи" value={money(deal.salesAmount, deal.currency)} />
                <FinRow label="Себестоимость" value={money(deal.costAmount, deal.currency)} />
                <FinRow label="Ожидаемый доход" value={money(deal.expectedIncome, deal.currency)} tone={Number(deal.expectedIncome) < 0 ? "text-rose-700" : "text-emerald-700"} />
                <div className="mt-2 flex items-center justify-between rounded-lg bg-white/70 px-2 py-1.5"><span className="text-[10px] text-[#667085]">{dealText(locale, "Текущий доход")}</span><span className={`font-mono text-sm font-semibold ${Number(deal.currentIncome) < 0 ? "text-rose-700" : "text-emerald-700"}`}>{money(deal.currentIncome, deal.currency)}</span></div>
              </div>
            </div>

            <section className="rounded-xl border border-[#e5e2da] bg-white shadow-sm">
              <Header title={`${dealText(locale, "Услуги в заказе")} (${deal.services.length})`} right={<><button type="button" onClick={() => setAddOpen(true)} disabled={!deal.orderId} title={deal.orderId ? dealText(locale, "Добавить услугу") : dealText(locale, "Сначала создайте заказ")} className="rounded-lg border border-[#e5e2da] px-2 py-1 text-[11px] text-[#344054] disabled:text-[#98a2b3]">+ {dealText(locale, "Добавить услугу")}</button><span className="text-ink/60">•••</span></>} />
              <div className="space-y-2 p-3">
                {deal.services.map((service) => (
                  <div key={service.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-[#f0eee8] bg-[#fbfaf7] p-2">
                    <div className="grid h-12 w-16 shrink-0 place-items-center overflow-hidden rounded-md bg-gradient-to-br from-[#dcebe4] to-[#b9d8ce] text-lg">{["TOUR", "HOTEL"].includes(service.type) && service.mediaId ? <img src={`/api/v1/public/media/${service.mediaId}/thumb`} alt={service.title} className="h-full w-full object-cover" /> : service.type === "FLIGHT" ? "✈️" : "🏨"}</div>
                    <div className="min-w-[220px] flex-1"><div className="text-xs font-semibold text-[#101828]">{dealText(locale, ({ TOUR: "Тур", HOTEL: "Отель", FLIGHT: "Авиабилет", TRANSFER: "Трансфер", INSURANCE: "Страховка", CRUISE: "Круиз", EXCURSION: "Экскурсия" } as Record<string, string>)[service.type] ?? service.type)} · {service.title}</div><div className="text-[10px] text-[#667085]">{countryName(deal.trip.country, locale)}{deal.trip.dateFrom ? ` · ${dateFrom} — ${dateTo}` : ""} · {deal.travelerCount ?? "—"} {dealText(locale, "чел.")}</div></div>
                    <div className={`grid ${multiService ? "grid-cols-1" : "grid-cols-3"} gap-4 text-right text-[10px]`}>{!multiService && <div><div className="text-[#98a2b3]">{dealText(locale, "Цена продажи")}</div><div className="font-mono text-xs font-semibold text-[#101828]">{money(service.clientPrice, deal.currency)}</div></div>}<div><div className="text-[#98a2b3]">{dealText(locale, "Себестоимость")}</div><div className="font-mono text-xs font-semibold text-[#344054]">{money(service.cost, deal.currency)}</div></div>{!multiService && <div><div className="text-[#98a2b3]">{dealText(locale, "Доход")}</div><div className="font-mono text-xs font-semibold text-emerald-700">{money(service.income, deal.currency)}</div></div>}</div>
                    {canEditServiceAmounts && <button type="button" onClick={() => setAmountEdit(service)} title={dealText(locale, "Редактировать сумму продажи и себестоимость")} className="rounded-lg border border-[#e5e2da] bg-white px-2 py-1 text-[11px] text-[#475467]">✎</button>}
                  </div>
                ))}
              </div>
            </section>

            <div id="deal-travelers"><TravelersTab deal={deal} requestTravelers={requestTravelers} orderTravelers={orderTravelers} readOnly={readOnly} onRefresh={() => setReload((v) => v + 1)} /></div>

            <section className="rounded-xl border border-[#e5e2da] bg-white shadow-sm">
              <Header title={dealText(locale, "Финансовая сводка по сделке")} right={<span className="text-ink/60">⌃</span>} />
              <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-4 xl:grid-cols-6">
                {[["Сумма продажи", deal.salesAmount], ["Себестоимость", deal.costAmount], ["Получено от клиента", deal.clientReceived], ["Долг клиента", deal.clientDebt], ["Оплачено поставщику", deal.supplierPaid], ["Долг перед поставщиком", deal.supplierDebt], ["Возврат клиенту", deal.clientRefundTotal], ["Возвраты в обработке", deal.clientRefundPending], ["Возврат от поставщика", deal.supplierRefunded], ["Штрафы клиента", deal.clientPenalty], ["Штрафы от поставщика", deal.supplierPenalty], ["Ожидаемый доход", deal.expectedIncome], ["Текущий доход", deal.currentIncome]].map(([label, value]) => <Mini key={label} label={label} value={money(value, deal.currency)} />)}
              </div>
            </section>

            <div className="grid gap-3 lg:grid-cols-2">
              <Panel title={dealText(locale, "Платежи клиента")} action={clientPayable ? <button type="button" onClick={() => setPaymentOpen(true)} className="text-[11px] font-semibold text-[#0f6b5f]">+ {dealText(locale, "Добавить платёж")}</button> : <span className="text-[10px] text-[#98a2b3]">{!deal.orderId ? dealText(locale, "Заказ не создан") : financialLocked ? dealText(locale, "Заказ закрыт") : dealText(locale, "Недоступно на этой стадии")}</span>} totals={[["Всего получено", money(deal.clientReceived, deal.currency)], ["Возвращено", money(deal.clientRefundTotal, deal.currency)], ["Остаток к оплате", money(deal.clientDebt, deal.currency)]]}>
                {deal.payments.length + deal.refunds.length === 0 ? <Empty text="Платежей клиента нет" /> : <SimpleRows rows={[...deal.payments.map((p) => [new Date(p.date).toLocaleDateString("ru-RU"), "Оплата клиента", money(p.amount, p.currency), p.method ?? "—", statusRu(p.status), p.status !== "REFUNDED" ? <span className="inline-flex gap-2">{p.status === "PENDING" && canConfirmClientPayments && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void confirmClientPayment(p.code)} className="text-[10px] font-semibold text-emerald-700">{dealText(locale, "Подтвердить")}</button>}<button type="button" onClick={() => setEditingClientPayment(p)} className="text-[10px] font-semibold text-[#0f6b5f]">✎</button>{canDeletePayments && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void deleteClientPayment(p.code)} className="text-[10px] font-semibold text-rose-700 disabled:opacity-50">{dealText(locale, "Удалить")}</button>}</span> : null]), ...deal.refunds.map((r) => [new Date(r.date).toLocaleDateString("ru-RU"), "Возврат клиенту", `−${money(r.amount, r.currency)}`, r.method ?? "—", statusRu(r.status), <span className="inline-flex gap-2">{r.status === "REQUESTED" && canApproveRefunds && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void approveRefund(r.code)} className="text-[10px] font-semibold text-emerald-700">{dealText(locale, "Согласовать")}</button>}{r.status === "APPROVED" && canExecuteRefunds && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void processRefund(r.code)} className="text-[10px] font-semibold text-emerald-700">{dealText(locale, "Провести")}</button>}<button type="button" onClick={() => setEditingRefund(r)} className="text-[10px] font-semibold text-[#0f6b5f]">✎</button>{canDeleteRefunds && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void deleteClientRefund(r.code)} className="text-[10px] font-semibold text-rose-700 disabled:opacity-50">{dealText(locale, "Удалить")}</button>}</span>])]} head={["Дата", "Тип", "Сумма", "Метод", "Статус", ""]} />}
              </Panel>
              <Panel title={dealText(locale, "Расчёты с поставщиком")} action={canManageSupplierPayments && supplierPayable ? <button type="button" onClick={() => setSupplierPaymentOpen(true)} className="text-[11px] font-semibold text-[#0f6b5f]">+ {dealText(locale, "Добавить платёж")}</button> : <span className="text-[10px] text-[#98a2b3]">{!canManageSupplierPayments ? dealText(locale, "Недостаточно прав") : !deal.orderId ? dealText(locale, "Заказ не создан") : financialLocked ? dealText(locale, "Заказ закрыт") : dealText(locale, "Недоступно на этой стадии")}</span>} totals={[["Всего оплачено", money(deal.supplierPaid, deal.currency)], ["Возврат от поставщика", money(deal.supplierRefunded, deal.currency)], ["Остаток поставщику", money(deal.supplierDebt, deal.currency)]]}>
                {deal.payouts.length === 0 ? <Empty text="Расчётов с поставщиком нет" /> : <SimpleRows rows={deal.payouts.map((p) => [new Date(p.date).toLocaleDateString("ru-RU"), p.supplierName ?? p.supplierCode ?? "—", p.direction === "INCOMING" ? dealText(locale, "Возврат от поставщика") : dealText(locale, "Оплата поставщику"), money(p.amount, p.currency), p.method ?? "—", statusRu(p.status), p.status !== "CANCELLED" ? <span className="inline-flex gap-2">{p.status === "PENDING" && canConfirmSupplierPayments && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void confirmSupplierPayment(p.code)} className="text-[10px] font-semibold text-emerald-700">{dealText(locale, "Подтвердить")}</button>}{p.direction !== "INCOMING" && <button type="button" onClick={() => setEditingPayout(p)} className="text-[10px] font-semibold text-[#0f6b5f]">✎</button>}{canDeletePayments && p.status !== "CANCELLED" && <button type="button" title={dealText(locale, "Удалить") } disabled={Boolean(actionBusy)} onClick={() => void deleteSupplierPayment(p.code)} className="text-[10px] font-semibold text-rose-700 disabled:opacity-50">🗑</button>}</span> : null])} head={["Дата", "Поставщик", "Тип", "Сумма", "Метод", "Статус", ""]} />}
              </Panel>
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
              <PaymentSchedule sequence={deal.sequence} currency={deal.currency} />
              <section className="rounded-xl border border-[#e5e2da] bg-white shadow-sm"><Header title={dealText(locale, "Штрафы и возвраты")} right={<button type="button" onClick={() => setTab("penalties")} className="rounded border border-[#0f6b5f] px-2 py-1 text-[10px] font-semibold text-[#0f6b5f]">{dealText(locale, "Редактировать штрафы")}</button>} /><div className="divide-y divide-[#f0eee8] px-4 text-[11px]"><Line label="Штрафы клиента" value={money(deal.clientPenalty, deal.currency)} /><Line label="Штрафы от поставщика" value={money(deal.supplierPenalty, deal.currency)} /><Line label="Возврат клиенту" value={money(deal.clientRefundTotal, deal.currency)} /><Line label="Возврат от поставщика" value={money(deal.supplierRefunded, deal.currency)} /></div></section>
            </div>

            <section className="rounded-xl border border-[#e5e2da] bg-white shadow-sm">
              <div className="flex flex-wrap gap-1 border-b border-[#f0eee8] px-2 pt-2">{TABS.map(([key, label]) => <button key={key} type="button" onClick={() => setTab(key)} className={`border-b-2 px-2 py-2 text-[11px] font-medium ${tab === key ? "border-[#0f6b5f] text-[#0f6b5f]" : "border-transparent text-[#667085]"}`}>{dealText(locale, label)}</button>)}</div>
              <div className="p-4 text-xs">{tab === "overview" && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"><Info label="Общий номер" value={deal.sequence} /><Info label="Заявка" value={deal.requestCode} /><Info label="Заказ" value={deal.orderCode ?? "—"} /><Info label="Бронь" value={deal.bookingCode ?? "—"} /><Info label="Стадия" value={deal.stageLabel} /><Info label="Статус" value={dealStatus(locale, deal.status)} /><Info label="Дата услуги" value={dateFrom} /><Info label="Окончание услуги" value={dateTo} /><Info label="Сумма продажи" value={money(deal.salesAmount, deal.currency)} /><Info label="Себестоимость" value={money(deal.costAmount, deal.currency)} /><Info label="Фин. статус" value={deal.financialStatus} /><Info label="Оплата клиента" value={deal.paymentStatus} /><Info label="Оплата поставщику" value={deal.supplierPaymentStatus} /></div>}{tab === "services" && <div className="space-y-2"><div className="flex justify-between rounded-lg bg-[#f2faf7] px-2 py-2 font-semibold"><span>{dealText(locale, "Сумма продажи")}</span><span className="font-mono">{money(deal.salesAmount, deal.currency)}</span></div>{deal.services.map((s) => <div key={s.id} className="flex justify-between border-b border-[#f0eee8] py-2"><span>{s.title}</span><span className="font-mono">{multiService ? money(s.cost, deal.currency) : `${money(s.clientPrice, deal.currency)} / ${money(s.cost, deal.currency)}`}</span></div>)}</div>}{tab === "client" && <SimpleRows rows={[...deal.payments.map((p) => [new Date(p.date).toLocaleDateString("ru-RU"), "Оплата клиента", money(p.amount, p.currency), p.method ?? "—", statusRu(p.status)]), ...deal.refunds.map((r) => [new Date(r.date).toLocaleDateString("ru-RU"), "Возврат клиенту", `−${money(r.amount, r.currency)}`, r.method ?? "—", statusRu(r.status)])]} head={["Дата", "Тип", "Сумма", "Метод", "Статус"]} />}{tab === "supplier" && <SimpleRows rows={deal.payouts.map((p) => [new Date(p.date).toLocaleDateString("ru-RU"), p.direction === "INCOMING" ? dealText(locale, "Возврат от поставщика") : dealText(locale, "Оплата поставщику"), money(p.amount, p.currency), p.method ?? "—", statusRu(p.status)])} head={["Дата", "Тип", "Сумма", "Метод", "Статус"]} />}{tab === "penalties" && <div className="space-y-3"><div className="space-y-2"><Info label="Штраф клиента" value={money(deal.clientPenalty, deal.currency)} /><Info label="Штраф от поставщика" value={money(deal.supplierPenalty, deal.currency)} /><Info label="Возвращено клиенту" value={money(deal.clientRefundTotal, deal.currency)} /><Info label="Возврат поставщика" value={money(deal.supplierRefunded, deal.currency)} /></div><CancellationTab deal={deal} onSaved={() => setReload((v) => v + 1)} /></div>}{tab === "docs" && <DocumentsTab deal={deal} />}{tab === "communications" && <CommunicationsTab deal={deal} />}{tab === "history" && <HistoryTab deal={deal} />}</div>
            </section>
          </div>

          <aside className="space-y-3">
            <div className="rounded-xl border border-[#e5e2da] bg-white p-3 shadow-sm"><div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-[#667085]"><span>✎</span>{dealText(locale, "Статус и действия")}</div><div className="flex items-center justify-between rounded-lg border border-[#e5e2da] px-2 py-2 text-xs"><span className="text-[#667085]">{deal.stage === "REQUEST" ? dealText(locale, "Статус заявки") : deal.stage === "BOOKING" ? dealText(locale, "Статус брони") : dealText(locale, "Статус заказа")}</span><span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusTone(deal.status)}`}>{dealStatus(locale, deal.status)}</span></div>{actionError && <div className="mt-2 rounded bg-rose-50 px-2 py-1 text-[10px] text-rose-700">{actionError}</div>}{needsTravelerData && <a href="#deal-travelers" className="mb-2 block w-full rounded-lg bg-[#0f6b5f] px-3 py-2 text-center text-xs font-semibold text-white">{dealText(locale, "Заполнить данные туристов →")}</a>}{canConfirmPayment && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void confirmPendingPayment()} className="mb-2 block w-full rounded-lg bg-[#0f6b5f] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{actionBusy === "confirm-payment" ? dealText(locale, "Подтверждение…") : `${dealText(locale, "Подтвердить оплату")} · ${pendingPayment?.code ?? ""}`}</button>}{pendingPayment && !canManagePayments && <div className="mb-2 rounded bg-amber-50 px-2 py-1 text-[10px] text-amber-700">{dealText(locale, "Оплата создана и ожидает подтверждения финансистом.")}</div>}{closeBlockedByServiceDate && <div className="mt-2 rounded bg-amber-50 px-2 py-1 text-[10px] text-amber-700">{dealText(locale, "Полное закрытие доступно после окончания услуги:")} {new Date(`${serviceEndIso}T00:00:00`).toLocaleDateString("ru-RU")}. {dealText(locale, "Сделку можно завершить после всех расчётов, но не закрыть раньше этой даты.")}</div>}{clientRefundDue > 0 && <div className="mt-2 rounded bg-amber-50 px-2 py-1 text-[10px] text-amber-700">{locale === "az" ? <>Müştərinin xidmət dəyərindən artıq {money(String(clientRefundDue), deal.currency)} məbləği qalıb. Bu pulu müştəriyə qaytarın və ya gəlir/cərimə kimi tanıyın — o vaxta qədər bağlamaq qadağandır.</> : <>У клиента осталось {money(String(clientRefundDue), deal.currency)} сверх стоимости услуги. Верните эти деньги клиенту или признайте их доходом/штрафом — до этого закрытие запрещено.</>}</div>}{servicePaymentRisk && <div className="mt-2 rounded bg-rose-50 px-2 py-1 text-[10px] text-rose-700">{locale === "az" ? <>Xidmətin başlamasına {daysToService} gün qalıb, amma ödənişlər tam tamamlanmayıb: müştərinin borcu {money(deal.clientDebt, deal.currency)}, təchizatçıya borc {money(deal.supplierDebt, deal.currency)}.</> : <>До начала услуги {daysToService} дн., но платежи полностью не завершены: долг клиента {money(deal.clientDebt, deal.currency)}, долг поставщику {money(deal.supplierDebt, deal.currency)}.</>}</div>}<div className="mt-2 space-y-1.5">{(deal.stage === "BOOKING" && deal.status !== "NEW" && deal.bookingId || deal.stage === "ORDER" && deal.status !== "NEW" && deal.orderId) && !readOnly && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void undoLastAction()} className="mb-2 block w-full rounded-lg border border-[#4f46e5]/30 bg-[#eef2ff] px-3 py-2 text-xs font-semibold text-[#4f46e5] disabled:opacity-50">{actionBusy === "undo" ? dealText(locale, "Возврат…") : dealText(locale, "Вернуть назад")}</button>}{deal.stage === "REQUEST" && !readOnly && deal.status !== "CLOSED" && !/CANCEL|REJECT|UNAVAILABLE/.test(deal.status) && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void cancelDeal()} className="mb-2 block w-full rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-50">{actionBusy === "cancel-deal" ? dealText(locale, "Отмена…") : deal.stage === "REQUEST" ? dealText(locale, "Отменить заявку") : deal.stage === "BOOKING" ? dealText(locale, "Отменить бронь") : dealText(locale, "Отменить заказ")}</button>}{deal.orderId && ["IN_PROCESSING", "WAITING_FOR_DATA"].includes(deal.status) && orderTravelers.length > 0 && orderTravelers.every((traveler) => traveler.dataCompleteness === "COMPLETE" && Boolean(traveler.citizenship) && Boolean(traveler.passportSeries) && Boolean(traveler.passportNumber)) && !orderFinalConfirmedAt && !readOnly && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void finalConfirm()} className="mb-2 block w-full rounded-lg bg-[#0f6b5f] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{actionBusy === "final-confirm" ? dealText(locale, "Подтверждение…") : dealText(locale, "Подтвердить данные туристов")}</button>}{Object.entries(effectiveRequestActions).filter(([, enabled]) => enabled).length > 0 && <div className="mb-2 space-y-1 rounded-lg border border-[#e5e2da] p-2"><div className="text-[9px] font-semibold uppercase tracking-wide text-[#98a2b3]">{dealText(locale, "Заявка")}</div>{Object.entries(effectiveRequestActions).filter(([, enabled]) => enabled).map(([action]) => <button key={action} type="button" disabled={Boolean(actionBusy)} onClick={() => void runRequestAction(action)} className="block w-full rounded-lg border border-[#e5e2da] px-3 py-1.5 text-xs font-medium text-[#344054] disabled:opacity-50">{actionBusy === action ? dealText(locale, "Выполняется…") : dealText(locale, REQUEST_ACTION_LABELS[action] ?? action)}</button>)}</div>}{effectiveBookingActions.length > 0 && <div className="mb-2 space-y-1 rounded-lg border border-[#e5e2da] p-2"><div className="text-[9px] font-semibold uppercase tracking-wide text-[#98a2b3]">{dealText(locale, "Бронь")}</div>{effectiveBookingActions.map((action) => <button key={action} type="button" disabled={Boolean(actionBusy)} onClick={() => void runBookingAction(action)} className="block w-full rounded-lg border border-[#e5e2da] px-3 py-1.5 text-xs font-medium text-[#344054] disabled:opacity-50">{actionBusy === action ? dealText(locale, "Выполняется…") : dealText(locale, BOOKING_ACTION_LABELS[action] ?? action)}</button>)}</div>}{effectiveOrderActions.map((action, index) => <button key={action} type="button" disabled={Boolean(actionBusy)} onClick={() => void runAction(action)} className={`block w-full rounded-lg px-3 py-2 text-center text-xs font-semibold disabled:opacity-50 ${/cancel|problem|suspend/.test(action) ? "border border-rose-200 text-rose-700" : index === 0 ? "bg-[#0f6b5f] text-white" : "border border-[#e5e2da] text-[#344054]"}`}>{actionBusy === action ? dealText(locale, "Выполняется…") : dealText(locale, ACTION_LABELS[action] ?? action)}</button>)}{isCancellationApproved && !readOnly && <div className="mt-2 space-y-1.5">{canCancelDeal && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void runAction("cancel")} className="mb-2 block w-full rounded-lg bg-rose-700 px-3 py-2 text-center text-xs font-semibold text-white disabled:opacity-50">{actionBusy === "cancel" ? dealText(locale, "Отмена…") : dealText(locale, "Отменить заказ")}</button>}{canCloseDeal && <button type="button" disabled={Boolean(actionBusy) || hasOutstandingDebt} onClick={() => void runAction("close")} className="block w-full rounded-lg bg-[#0f6b5f] px-3 py-2 text-center text-xs font-semibold text-white disabled:opacity-50">{actionBusy === "close" ? dealText(locale, "Закрытие…") : dealText(locale, "Закрыть сделку")}</button>}{canReopenDeal && <button type="button" disabled={Boolean(actionBusy)} onClick={() => void runAction("reopen")} className="block w-full rounded-lg border border-[#e5e2da] px-3 py-2 text-center text-xs font-semibold text-[#344054] disabled:opacity-50">{actionBusy === "reopen" ? dealText(locale, "Возврат…") : dealText(locale, "Вернуть назад")}</button>}{hasOutstandingDebt && <div className="rounded bg-amber-50 px-2 py-1 text-[10px] text-amber-700">{dealText(locale, "Закрытие станет доступно после возврата клиенту или утверждения штрафов.")}</div>}</div>}{(deal.status === "CANCELLED" || deal.orderStatus === "CLOSED") && Number(deal.supplierDebt) > 0 && !readOnly && <button type="button" onClick={() => setDebtWriteOffOpen(true)} className="mt-2 block w-full rounded-lg border border-amber-300 px-3 py-2 text-xs font-semibold text-amber-800">{dealText(locale, "Списать долги")}</button>}{deal.status === "CANCELLED" && Number(deal.supplierRefundDue) > 0 && <button type="button" onClick={() => setWriteOffOpen(true)} className="mt-2 w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">{dealText(locale, "Признать убытком и закрыть")}</button>}</div></div>{showClosePanel && <div id="deal-close-panel" className="rounded-xl border border-[#e5e2da] bg-white p-3 shadow-sm"><div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-[#667085]"><span>✓</span>{dealText(locale, "Закрытие сделки")}</div>{deal.orderStatus === "CLOSED" ? <div className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">{dealText(locale, "Сделка закрыта: услуга оказана, все расчёты завершены.")}</div> : <><ul className="space-y-1.5 text-[11px]">{closeChecklist.map((item) => <li key={item.key} className={`flex items-start gap-2 rounded-lg px-2 py-1.5 ${item.ok ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}><span className="font-bold">{item.ok ? "✓" : "✕"}</span><span><span className="font-medium">{dealText(locale, item.label)}</span>{item.detail ? <span className="block text-[10px] opacity-80">{item.detail}</span> : null}</span></li>)}</ul>{canCloseDeal && !readOnly ? <button type="button" disabled={Boolean(actionBusy) || !closeReady} onClick={() => void runAction("close")} className="mt-2 block w-full rounded-lg bg-[#0f6b5f] px-3 py-2 text-center text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">{actionBusy === "close" ? dealText(locale, "Закрытие…") : dealText(locale, "Закрыть сделку")}</button> : <div className="mt-2 rounded bg-[#f6f4ef] px-2 py-1 text-[10px] text-[#667085]">{dealText(locale, "Закрывает сделку финансист.")}</div>}</>}</div>}
            <div className="rounded-xl border border-[#e5e2da] bg-white p-3 shadow-sm"><div className="mb-3 text-[10px] font-semibold uppercase tracking-wide text-[#667085]">{dealText(locale, "История этапов")}</div><Timeline title={dealText(locale, "Заявка создана")} code={deal.requestCode} date={deal.orderCode ? dealText(locale, "Завершена") : dealText(locale, "Текущий этап")} tone={deal.orderCode ? "done" : "current"} /><Timeline title={dealText(locale, "Заказ создан")} code={deal.orderCode} date={deal.bookingCode ? dealText(locale, "Завершён") : deal.orderCode ? dealText(locale, "Текущий этап") : dealText(locale, "Ожидает")} tone={deal.bookingCode ? "done" : deal.orderCode ? "current" : "todo"} /><Timeline title={dealText(locale, "Бронь")} code={deal.bookingCode ?? dealText(locale, "ожидает создания")} date={deal.bookingStatus === "COMPLETED" ? (deal.bookingCompletedAt ? new Date(deal.bookingCompletedAt).toLocaleDateString("ru-RU") : "Завершена") : deal.bookingCode ? dealText(locale, "Текущий этап") : dealText(locale, "Ожидает")} tone={deal.bookingStatus === "COMPLETED" ? "done" : deal.bookingCode ? "current" : "todo"} />{["COMPLETED", "CLOSED", "CANCELLED_CLOSED"].includes(deal.status) && <Timeline title={dealText(locale, "Сделка завершена")} code={deal.sequence} date={deal.trip.dateTo ? new Date(deal.trip.dateTo).toLocaleDateString("ru-RU") : "Завершена"} tone="done" />}{(deal.status === "CLOSED" || deal.status === "CANCELLED_CLOSED") && <Timeline title={dealText(locale, "Сделка закрыта")} code={deal.sequence} date={deal.trip.dateTo ? new Date(deal.trip.dateTo).toLocaleDateString("ru-RU") : "Закрыта"} tone="done" />}</div>
            {user && !readOnly ? <div className="rounded-xl border border-[#e5e2da] bg-white p-3 shadow-sm"><OperationalNotes entityType={deal.orderId ? "Order" : "Request"} entityId={deal.orderId ?? deal.requestId} permissions={user.permissions} currentUserId={user.id} currentRole={user.role} /></div> : null}
            <ClientChats deal={deal} canSend={Boolean(user?.permissions.includes("whatsapp.send"))} />
          </aside>
        </div>
      </div>
      {refundOpen && deal.orderId && <CreatePaymentForm open defaultDirection="EXPENSE" onClose={() => setRefundOpen(false)} presetOrder={{ id: deal.orderId, label: deal.orderCode ?? deal.sequence, amount: deal.clientReceived, currency: deal.currency }} onCreated={() => { setRefundOpen(false); setReload((v) => v + 1); }} />}
      {paymentOpen && deal.orderId && <CreatePaymentForm open onClose={() => setPaymentOpen(false)} presetOrder={{ id: deal.orderId, label: deal.orderCode ?? deal.sequence, amount: deal.clientDebt, currency: deal.currency }} onCreated={() => { setPaymentOpen(false); setReload((v) => v + 1); }} />}
      {supplierPaymentOpen && deal.orderId && <CreateSupplierPaymentForm orderId={deal.orderId} orderCode={deal.orderCode ?? deal.sequence} bookingId={deal.bookingId ?? undefined} bookingCode={deal.bookingCode ?? undefined} fallbackCost={deal.supplierDebt} defaultSupplierCode={deal.supplierCode} defaultSupplierName={deal.supplierName} onClose={() => setSupplierPaymentOpen(false)} onCreated={() => { setSupplierPaymentOpen(false); setReload((v) => v + 1); }} />}
      {editingClientPayment && <EditClientPaymentModal payment={editingClientPayment} onClose={() => setEditingClientPayment(null)} onSaved={() => { setEditingClientPayment(null); setReload((v) => v + 1); }} />}
      {editingRefund && <EditRefundModal refund={editingRefund} onClose={() => setEditingRefund(null)} onSaved={() => { setEditingRefund(null); setReload((v) => v + 1); }} />}
      {editingPayout && <EditSupplierPayoutModal payout={editingPayout} onClose={() => setEditingPayout(null)} onSaved={() => { setEditingPayout(null); setReload((v) => v + 1); }} />}
      {editOpen && <DealEditModal deal={deal} onClose={() => setEditOpen(false)} onSaved={() => { setEditOpen(false); setReload((v) => v + 1); }} />}
      {clientDebtWriteOffOpen && <ClientDebtWriteOffModal deal={deal} onClose={() => setClientDebtWriteOffOpen(false)} onSaved={() => { setClientDebtWriteOffOpen(false); setReload((v) => v + 1); }} />}
      {cancelRequestOpen && deal.orderId && <RequestCancellationModal orderId={deal.orderId} onClose={() => setCancelRequestOpen(false)} onSaved={() => { setCancelRequestOpen(false); setReload((v) => v + 1); }} />}
      {debtWriteOffOpen && <SupplierDebtWriteOffModal deal={deal} onClose={() => setDebtWriteOffOpen(false)} onSaved={() => { setDebtWriteOffOpen(false); setReload((v) => v + 1); }} />}
      {writeOffOpen && <WriteOffModal deal={deal} onClose={() => setWriteOffOpen(false)} onSaved={() => { setWriteOffOpen(false); setReload((v) => v + 1); }} />}
      {amountEdit && <ServiceAmountsModal deal={deal} service={amountEdit} onClose={() => setAmountEdit(null)} onSaved={() => { setAmountEdit(null); setReload((v) => v + 1); }} />}
      {addOpen && <AddServiceModal deal={deal} onClose={() => setAddOpen(false)} onSaved={() => { setAddOpen(false); setReload((v) => v + 1); }} />}
    </div>
  );
}

function Header({ title, right }: { title: string; right?: React.ReactNode }) { const locale = useLocale(); return <div className="flex items-center justify-between border-b border-[#f0eee8] px-3 py-2.5"><h3 className="text-xs font-semibold text-[#101828]">{dealText(locale, title)}</h3><div className="flex items-center gap-2">{right}</div></div>; }
function InfoCard({ title, icon, action, children }: { title: string; icon: string; action?: React.ReactNode; children: React.ReactNode }) { const locale = useLocale(); return <div className="rounded-xl border border-[#e5e2da] bg-white p-3 shadow-sm"><div className="mb-2 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-[#667085]"><span className="flex items-center gap-1.5"><span className="text-[#0f6b5f]">{icon}</span>{dealText(locale, title)}</span>{action}</div>{children}</div>; }
function FlowStep({ title, code, state, detail }: { title: string; code: string | null; state: "done" | "current" | "todo"; detail: string }) { const locale = useLocale(); return <div className={`flex-1 rounded-xl border p-3 ${state === "current" ? "border-[#0f6b5f] bg-[#eef8f3]" : state === "done" ? "border-emerald-200 bg-emerald-50" : "border-[#e5e2da] bg-white"}`}><div className="text-[10px] uppercase tracking-wide text-[#667085]">{dealText(locale, title)}</div><div className="mt-1 font-mono text-xs font-semibold text-[#101828]">{code ?? dealText(locale, "Не создан")}</div><div className="mt-1 text-[10px] text-[#667085]">{dealText(locale, detail)}</div></div>; }
function Arrow() { return <div className="hidden items-center px-1 text-[#98a2b3] md:flex">→</div>; }
function FinRow({ label, value, tone }: { label: string; value: string; tone?: string }) { const locale = useLocale(); return <div className="flex items-center justify-between border-b border-[#d9e6e1] py-1 text-[11px] last:border-0"><span className="text-[#667085]">{dealText(locale, label)}</span><span className={`font-mono text-xs font-semibold ${tone ?? "text-[#101828]"}`}>{value}</span></div>; }
function Mini({ label, value }: { label: string; value: string }) { const locale = useLocale(); return <div className="rounded-lg border border-[#f0eee8] bg-[#fbfaf7] px-2 py-1.5"><div className="text-[9px] text-[#98a2b3]">{dealText(locale, label)}</div><div className="mt-0.5 font-mono text-[12px] font-semibold text-[#101828]">{value}</div></div>; }
function Panel({ title, action, totals, children }: { title: string; action?: React.ReactNode; totals: Array<[string, string]>; children: React.ReactNode }) { const locale = useLocale(); return <section className="rounded-xl border border-[#e5e2da] bg-white shadow-sm"><Header title={title} right={action} /><div className="p-3">{children}<div className="mt-2 space-y-1 border-t border-[#f0eee8] pt-2 text-[10px]">{totals.map(([l, v]) => <div key={l} className="flex justify-between"><span className="text-[#98a2b3]">{dealText(locale, l)}</span><span className="font-mono font-semibold text-[#344054]">{v}</span></div>)}</div></div></section>; }
function SimpleRows({ rows, head }: { rows: React.ReactNode[][]; head: string[] }) { const locale = useLocale(); if (rows.length === 0) return <Empty text="Нет данных" />; return <table className="w-full text-left text-[10px]"><thead className="text-[#98a2b3]"><tr>{head.map((h) => <th key={h} className="py-1 font-medium">{dealText(locale, h)}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i} className="border-t border-[#f0eee8]">{r.map((c, j) => <td key={j} className={`py-1.5 ${j === 1 ? "font-mono" : ""}`}>{typeof c === "string" ? dealText(locale, c) : c}</td>)}</tr>)}</tbody></table>; }
function Line({ label, value }: { label: string; value: string }) { const locale = useLocale(); return <div className="flex justify-between py-2"><span className="text-[#667085]">{dealText(locale, label)}</span><span className="font-mono font-semibold text-[#344054]">{value}</span></div>; }
function Info({ label, value }: { label: string; value: string }) { const locale = useLocale(); return <div className="flex justify-between border-b border-[#f0eee8] py-1.5"><span className="text-[#98a2b3]">{dealText(locale, label)}</span><span className="font-medium text-[#344054]">{value}</span></div>; }
function Empty({ text }: { text: string }) { const locale = useLocale(); return <div className="rounded-lg border border-dashed border-[#e5e2da] bg-[#fbfaf7] px-3 py-4 text-[10px] text-[#98a2b3]">{dealText(locale, text)}</div>; }
function Timeline({ title, code, date, tone }: { title: string; code: string | null; date: string; tone: "done" | "current" | "todo" }) { const locale = useLocale(); return <div className="relative flex gap-2 pb-3 last:pb-0"><span className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full text-[8px] text-white ${tone === "done" ? "bg-emerald-600" : tone === "current" ? "bg-[#0f6b5f]" : "bg-[#d0d5dd]"}`}>{tone === "done" ? "✓" : "•"}</span><div><div className="text-[10px] font-medium text-[#344054]">{dealText(locale, title)}</div><div className="font-mono text-[9px] text-[#98a2b3]">{code ?? "—"}</div><div className="text-[9px] text-[#98a2b3]">{dealText(locale, date)}</div></div></div>; }


function PaymentSchedule({ sequence, currency }: { sequence: string; currency: string }) {
  const locale = useLocale();
  const [items, setItems] = React.useState<Array<{ id: string; stage: string; dueDate: string; amount: string; percent: number | null; condition: string | null; status: string }>>([]);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [noOrder, setNoOrder] = React.useState(false);
  const [form, setForm] = React.useState({ stage: "", dueDate: "", amount: "", percent: "", condition: "" });
  const load = React.useCallback(() => { dealsApi.schedule(sequence).then((rows) => { setItems(rows); setNoOrder(false); }).catch((e) => { const msg = (e as Error).message; if (msg.includes("no order")) { setNoOrder(true); setError(""); } else setError(msg); }); }, [sequence]);
  React.useEffect(() => { load(); }, [load]);
  async function add() {
    if (!form.stage.trim() || !form.dueDate || !Number(form.amount)) { setError("Заполните этап, срок и сумму"); return; }
    setBusy(true); setError("");
    try {
      await dealsApi.createSchedule(sequence, { stage: form.stage.trim(), dueDate: form.dueDate, amount: Number(form.amount), percent: form.percent ? Number(form.percent) : undefined, condition: form.condition.trim() || undefined });
      setForm({ stage: "", dueDate: "", amount: "", percent: "", condition: "" }); setOpen(false); load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function setStatus(id: string, status: string) { setBusy(true); try { await dealsApi.updateSchedule(sequence, id, { status }); load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  const total = items.reduce((sum, item) => sum + Number(item.amount), 0);
  return <section className="rounded-xl border border-[#e5e2da] bg-white shadow-sm"><Header title={dealText(locale, "График платежей и штрафов")} right={!noOrder ? <button type="button" onClick={() => setOpen((v) => !v)} className="rounded-lg border border-[#e5e2da] px-2 py-1 text-[11px] text-[#344054]">+ {dealText(locale, "Добавить этап")}</button> : null} /><div className="p-3">
    {error && <div className="mb-2 rounded-lg bg-rose-50 px-2 py-1 text-[10px] text-rose-700">{error}</div>}
    {noOrder && <div className="rounded-lg border border-dashed border-[#cfcabf] bg-[#fbfaf7] p-4 text-[11px] text-[#667085]"><div className="font-medium text-[#344054]">{dealText(locale, "График появится после создания заказа")}</div><p className="mt-1">{dealText(locale, "Сначала сконвертируйте заявку в заказ, затем добавьте этапы оплаты и штрафы.")}</p></div>}
    {open && <div className="mb-3 grid gap-2 rounded-lg border border-[#d9e6e1] bg-[#f2faf7] p-2 sm:grid-cols-2"><input value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })} placeholder={dealText(locale, "Этап (например, Первоначальная оплата)")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><DateTextInput value={form.dueDate} onChange={(v) => setForm({ ...form, dueDate: v })} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><input value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder={dealText(locale, "Сумма")} inputMode="decimal" className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><input value={form.percent} onChange={(e) => setForm({ ...form, percent: e.target.value })} placeholder={dealText(locale, "Процент, %")} inputMode="numeric" className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><input value={form.condition} onChange={(e) => setForm({ ...form, condition: e.target.value })} placeholder={dealText(locale, "Условие / штраф")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px] sm:col-span-2" /><button type="button" disabled={busy} onClick={() => void add()} className="rounded bg-[#0f6b5f] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50 sm:col-span-2">{dealText(locale, "Сохранить этап")}</button></div>}
    {items.length === 0 ? <div className="rounded-lg border border-dashed border-[#cfcabf] bg-[#fbfaf7] p-4 text-[11px] text-[#667085]"><div className="font-medium text-[#344054]">{dealText(locale, "График не настроен")}</div><p className="mt-1">{dealText(locale, "Добавьте этапы оплаты: срок, сумму, процент и условие штрафа.")}</p></div> : <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-left text-[10px]"><thead className="text-[#98a2b3]"><tr><th className="py-1">{dealText(locale, "Этап")}</th><th>{dealText(locale, "Срок")}</th><th className="text-right">{dealText(locale, "Сумма")}</th><th className="text-right">%</th><th>{dealText(locale, "Условие")}</th><th>{dealText(locale, "Статус")}</th></tr></thead><tbody>{items.map((item) => <tr key={item.id} className="border-t border-[#f0eee8]"><td className="py-2 font-medium text-[#344054]">{item.stage}</td><td>{new Date(item.dueDate).toLocaleDateString("ru-RU")}</td><td className="text-right font-mono">{money(item.amount, currency)}</td><td className="text-right">{item.percent ?? "—"}</td><td className="max-w-[180px] text-[#667085]">{item.condition ?? "—"}</td><td><select value={item.status} disabled={busy} onChange={(e) => void setStatus(item.id, e.target.value)} className="rounded border border-[#e5e2da] bg-white px-1 py-0.5 text-[10px]"><option value="PLANNED">{dealText(locale, "План")}</option><option value="DUE">{dealText(locale, "Ожидает")}</option><option value="PAID">{dealText(locale, "Оплачен")}</option><option value="OVERDUE">{dealText(locale, "Просрочен")}</option><option value="CANCELLED">{dealText(locale, "Отменён")}</option></select></td></tr>)}</tbody></table><div className="mt-2 flex justify-between border-t border-[#f0eee8] pt-2 text-[10px]"><span className="text-[#98a2b3]">{dealText(locale, "Итого по графику")}</span><span className="font-mono font-semibold text-[#344054]">{money(String(total), currency)}</span></div></div>}
  </div></section>;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4" onClick={onClose}><div className="w-full max-w-lg rounded-xl border border-[#e5e2da] bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}><Header title={title} right={<button type="button" onClick={onClose} className="text-lg leading-none text-[#98a2b3]">×</button>} /><div className="p-4">{children}</div></div></div>;
}

function DealEditModal({ deal, onClose, onSaved }: { deal: DealRow; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const [customers, setCustomers] = React.useState<Array<{ id: string; firstName?: string | null; lastName?: string | null }>>([]);
  const [form, setForm] = React.useState({ customerId: deal.customerId ?? "", tripCountry: deal.trip.country ?? "", sourceChannel: deal.channel ?? "", requestedServiceDate: deal.trip.dateFrom?.slice(0, 10) ?? "", serviceEndDate: deal.trip.dateTo?.slice(0, 10) ?? "", travelerCount: deal.travelerCount ? String(deal.travelerCount) : "" });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  React.useEffect(() => { api.get<{ items: Array<{ id: string; firstName?: string | null; lastName?: string | null }> }>("/customers?pageSize=100").then((r) => setCustomers(r.items ?? [])).catch(() => undefined); }, []);
  async function save() {
    setBusy(true); setErr("");
    try {
      await api.patch(`/requests/${deal.requestId}/details`, { customerId: form.customerId || null, tripCountry: form.tripCountry || null, sourceChannel: form.sourceChannel || null, requestedServiceDate: form.requestedServiceDate || null, serviceEndDate: form.serviceEndDate || null, travelerCount: form.travelerCount ? Number(form.travelerCount) : null });
      onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={dealText(locale, "Редактировать сделку")} onClose={onClose}><div className="grid gap-3 text-xs">
    <label className="grid gap-1">{dealText(locale, "Клиент")}<select value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5"><option value="">{dealText(locale, "— не выбран —")}</option>{customers.map((c) => <option key={c.id} value={c.id}>{[c.firstName, c.lastName].filter(Boolean).join(" ") || c.id}</option>)}</select></label>
    <label className="grid gap-1">{dealText(locale, "Страна")}<input value={form.tripCountry} onChange={(e) => setForm({ ...form, tripCountry: e.target.value })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label>
    <div className="grid grid-cols-2 gap-2">
      <label className="grid gap-1">{dealText(locale, "Дата начала")}<DateTextInput value={form.requestedServiceDate} onChange={(v) => setForm({ ...form, requestedServiceDate: v })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label>
      <label className="grid gap-1">{dealText(locale, "Дата окончания")}<DateTextInput value={form.serviceEndDate} onChange={(v) => setForm({ ...form, serviceEndDate: v })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label>
    </div>
    <label className="grid gap-1">{dealText(locale, "Туристы")}<input type="number" min={1} value={form.travelerCount} onChange={(e) => setForm({ ...form, travelerCount: e.target.value })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label>
    <label className="grid gap-1">{dealText(locale, "Канал")}<input value={form.sourceChannel} onChange={(e) => setForm({ ...form, sourceChannel: e.target.value })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label>
    {err && <div className="rounded bg-rose-50 px-2 py-1 text-rose-700">{err}</div>}
    <button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-[#0f6b5f] px-3 py-2 font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Сохранение…") : dealText(locale, "Сохранить")}</button>
  </div></Modal>;
}

function ServiceAmountsModal({ deal, service, onClose, onSaved }: { deal: DealRow; service: DealRow["services"][number]; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const [salePrice, setSalePrice] = React.useState(String(service.clientPrice ?? ""));
  const [costPrice, setCostPrice] = React.useState(String(service.cost ?? ""));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  async function save() {
    setBusy(true); setError("");
    try {
      await api.patch(`/finance/deals/${encodeURIComponent(deal.sequence)}/services/${encodeURIComponent(service.id)}/amounts`, {
        salePrice: Number(salePrice), costPrice: Number(costPrice),
      });
      onSaved();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}><div className="w-full max-w-md rounded-xl bg-white p-5" onClick={(e) => e.stopPropagation()}>
    <div className="mb-3 flex justify-between"><b className="text-sm">{dealText(locale, "Сумма продажи и себестоимость")}</b><button type="button" onClick={onClose}>✕</button></div>
    <div className="mb-2 text-[11px] text-ink/60">{service.title}</div>
    <label className="mb-2 grid gap-1 text-xs">{dealText(locale, "Цена продажи")}<input type="number" min="0" step="0.01" value={salePrice} onChange={(e) => setSalePrice(e.target.value)} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label>
    <label className="mb-3 grid gap-1 text-xs">{dealText(locale, "Себестоимость")}<input type="number" min="0" step="0.01" value={costPrice} onChange={(e) => setCostPrice(e.target.value)} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label>
    {error && <div className="mb-2 rounded bg-rose-50 px-2 py-1 text-[11px] text-rose-700">{error}</div>}
    <div className="flex justify-end gap-2"><button type="button" onClick={onClose} className="rounded-lg border px-3 py-1.5 text-xs">{dealText(locale, "Отмена")}</button><button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-[#0f6b5f] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{dealText(locale, "Сохранить")}</button></div>
  </div></div>;
}

function AddServiceModal({ deal, onClose, onSaved }: { deal: DealRow; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const [products, setProducts] = React.useState<Array<{ id: string; title: string }>>([]);
  const [form, setForm] = React.useState({ productId: "", quantity: "1", price: "", serviceDate: "" });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  React.useEffect(() => { api.get<{ items: Array<{ id: string; title: string }> }>("/products?pageSize=100&status=PUBLISHED").then((r) => setProducts(r.items ?? [])).catch(() => undefined); }, []);
  async function save() {
    if (!form.productId || !Number(form.price)) { setErr("Выберите услугу и укажите цену"); return; }
    setBusy(true); setErr("");
    try {
      await api.post(`/orders/${deal.orderId}/items`, { productId: form.productId, quantity: Number(form.quantity) || 1, price: Number(form.price), serviceDate: form.serviceDate || undefined });
      onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={dealText(locale, "Добавить услугу в заказ")} onClose={onClose}><div className="grid gap-3 text-xs">
    <label className="grid gap-1">{dealText(locale, "Услуга")}<select value={form.productId} onChange={(e) => setForm({ ...form, productId: e.target.value })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5"><option value="">{dealText(locale, "— выберите —")}</option>{products.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
    <div className="grid grid-cols-2 gap-2"><label className="grid gap-1">{dealText(locale, "Количество")}<input type="number" min={1} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label><label className="grid gap-1">{dealText(locale, "Цена")}<input type="number" min={0} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label></div>
    <label className="grid gap-1">{dealText(locale, "Дата услуги")}<DateTextInput value={form.serviceDate} onChange={(v) => setForm({ ...form, serviceDate: v })} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" /></label>
    {err && <div className="rounded bg-rose-50 px-2 py-1 text-rose-700">{err}</div>}
    <button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-[#0f6b5f] px-3 py-2 font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Добавление…") : dealText(locale, "Добавить услугу")}</button>
  </div></Modal>;
}

function DocumentsTab({ deal }: { deal: DealRow }) {
  const locale = useLocale();
  const [items, setItems] = React.useState<DocumentListItem[]>([]);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    if (!deal.bookingCode) return;
    documentsApi.list({ pageSize: 100 }).then((page) => setItems(page.items.filter((d) => d.orderId === deal.orderId || (deal.bookingCode && d.bookingCode === deal.bookingCode)))).catch((e) => setError((e as Error).message));
  }, [deal.bookingCode, deal.orderId]);
  const financialDocs = [
    ...deal.payments.map((p) => ({ key: `pay-${p.id}`, code: p.code, title: dealText(locale, "Квитанция об оплате"), date: p.date, amount: p.amount, currency: p.currency, status: p.status })),
    ...deal.refunds.map((r) => ({ key: `ref-${r.id}`, code: r.code, title: dealText(locale, "Документ возврата клиенту"), date: r.date, amount: r.amount, currency: r.currency, status: r.status })),
    ...deal.payouts.map((p) => ({ key: `payout-${p.id}`, code: p.code, title: p.direction === "INCOMING" ? dealText(locale, "Документ возврата от поставщика") : dealText(locale, "Платёжное поручение поставщику"), date: p.date, amount: p.amount, currency: p.currency, status: p.status })),
  ];
  if (financialDocs.length === 0 && items.length === 0) return <Empty text="Документов по сделке нет" />;
  return <div className="space-y-3">
    {financialDocs.length > 0 && <div><div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[#98a2b3]">{dealText(locale, "Платежи и возвраты")}</div><div className="space-y-1">{financialDocs.map((d) => <div key={d.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#f0eee8] bg-[#fbfaf7] p-2 text-[11px]"><span className="font-mono font-semibold text-[#0f6b5f]">{d.code}</span><span className="flex-1">{d.title}</span><span className="text-[#667085]">{new Date(d.date).toLocaleDateString("ru-RU")}</span><span className="font-mono">{money(d.amount, d.currency)}</span><span>{dealText(locale, statusRu(d.status))}</span></div>)}</div></div>}
    {items.length > 0 && <div><div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[#98a2b3]">{dealText(locale, "Документы брони")}</div><div className="space-y-1">{items.map((d) => <Link key={d.id} href={`/app/documents/${d.id}`} className="flex items-center justify-between rounded-lg border border-[#f0eee8] bg-white p-2 text-[11px]"><span className="font-mono font-semibold text-[#0f6b5f]">{d.code}</span><span>{d.type}</span><span>{d.status}</span><span className="font-mono">{money(d.totalAmount, d.currency ?? "AZN")}</span></Link>)}</div></div>}
    {error && <div className="text-[10px] text-rose-600">{error}</div>}
  </div>;
}
function CommunicationsTab({ deal }: { deal: DealRow }) {
  const [items, setItems] = React.useState<Array<{ id: string; code: string; type: string; subject: string | null; body: string; occurredAt: string }>>([]);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    if (!deal.orderId) return;
    api.get<{ items: Array<{ id: string; code: string; type: string; subject: string | null; body: string; occurredAt: string }> }>(`/communications/context/ORDER/${deal.orderId}?pageSize=50`).then((r) => setItems(r.items ?? [])).catch((e) => setError((e as Error).message));
  }, [deal.orderId]);
  if (!deal.orderId) return <Empty text="Коммуникации появятся после создания заказа" />;
  if (error) return <Empty text={error} />;
  if (items.length === 0) return <Empty text="Коммуникаций по заказу нет" />;
  return <div className="space-y-2">{items.map((c) => <div key={c.id} className="rounded-lg border border-[#f0eee8] bg-[#fbfaf7] p-2 text-[11px]"><div className="flex justify-between"><span className="font-semibold">{c.subject ?? c.type}</span><span className="text-[#98a2b3]">{new Date(c.occurredAt).toLocaleString("ru-RU")}</span></div><div className="mt-1 text-[#667085]">{c.body}</div></div>)}</div>;
}

function WriteOffModal({ deal, onClose, onSaved }: { deal: DealRow; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const [amount, setAmount] = React.useState(deal.supplierRefundDue);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  async function submit() {
    if (!reason.trim()) { setErr("Укажите причину"); return; }
    setBusy(true); setErr("");
    try {
      await api.post(`/orders/${deal.orderId}/financial-settlement/write-off-supplier`, { amount, reason: reason.trim() });
      onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={dealText(locale, "Признать убытком и закрыть")} onClose={onClose}><div className="grid gap-3 text-xs">
    <div className="rounded-lg bg-amber-50 p-2 text-amber-800">Поставщик не вернул {money(deal.supplierRefundDue, deal.currency)}. Сумма будет списана в убыток, клиентский штраф рассчитан по штрафу поставщика.</div>
    <label className="grid gap-1">{dealText(locale, "Сумма списания")}<input value={amount} onChange={(e) => setAmount(e.target.value)} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" inputMode="decimal" /></label>
    <label className="grid gap-1">{dealText(locale, "Причина")}<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="rounded-lg border border-[#e5e2da] px-2 py-1.5" placeholder={dealText(locale, "Почему поставщик не возвращает деньги")} /></label>
    {err && <div className="rounded bg-rose-50 px-2 py-1 text-rose-700">{err}</div>}
    <button type="button" disabled={busy} onClick={() => void submit()} className="rounded-lg bg-amber-600 px-3 py-2 font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Списание…") : dealText(locale, "Признать убытком и закрыть")}</button>
  </div></Modal>;
}

function TravelersTab({ deal, requestTravelers, orderTravelers, readOnly, onRefresh }: { deal: DealRow; requestTravelers: Array<{ id: string; position: number; firstName: string; lastName: string; birthDate: string; citizenship?: string | null; passportSeries?: string | null; passportNumber?: string | null; passportExpiry?: string | null }>; orderTravelers: Array<{ id: string; firstName: string; lastName: string; birthDate: string | null; citizenship: string | null; passportSeries: string | null; passportNumber: string | null; passportExpiry: string | null; dataCompleteness: string }>; readOnly: boolean; onRefresh: () => void }) {
  const locale = useLocale();
  const [form, setForm] = React.useState({ firstName: "", lastName: "", phone: "", birthDate: "", passportSeries: "", passportNumber: "", passportExpiry: "", citizenship: "" });
  const [sameAsClient, setSameAsClient] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [editingTravelerId, setEditingTravelerId] = React.useState<string | null>(null);
  const [addingTraveler, setAddingTraveler] = React.useState(false);
  const expected = deal.travelerCount ?? requestTravelers.length;
  const isOrder = Boolean(deal.orderId);
  const canFill = false;
  React.useEffect(() => {
    if (!sameAsClient || requestTravelers.length > 0) return;
    const parts = (deal.customerName ?? "").trim().split(/\s+/).filter(Boolean);
    setForm((f) => ({ ...f, firstName: f.firstName || parts[0] || "", lastName: f.lastName || parts.slice(1).join(" ") || "", phone: f.phone || deal.customerPhone || "" }));
  }, [sameAsClient, deal.customerName, deal.customerPhone, requestTravelers.length]);
  if (isOrder) {
    const canEditOrder = !readOnly;
    return <section className="rounded-xl border border-[#e5e2da] bg-white shadow-sm"><Header title={`${dealText(locale, "Туристы")} (${orderTravelers.length})`} /><div className="space-y-2 p-3">{orderTravelers.length === 0 ? <Empty text="Туристы не заполнены" /> : <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-[10px]"><thead className="text-[#98a2b3]"><tr>{["Фамилия и имя", "Гражданство", "Дата рождения", "Паспорт", "Срок", "Статус", ""].map((h) => <th key={h} className="px-2 py-1 font-medium">{dealText(locale, h)}</th>)}</tr></thead><tbody>{orderTravelers.map((traveler) => editingTravelerId === traveler.id ? <tr key={traveler.id}><td colSpan={7} className="py-2"><OrderTravelerEditRow orderId={deal.orderId!} traveler={traveler} onSaved={() => { setEditingTravelerId(null); onRefresh(); }} /></td></tr> : <tr key={traveler.id} className="border-t border-[#f0eee8]"><td className="px-2 py-1.5 font-semibold">{traveler.lastName} {traveler.firstName}</td><td className="px-2 py-1.5">{traveler.citizenship ?? "—"}</td><td className="px-2 py-1.5">{traveler.birthDate ? new Date(traveler.birthDate).toLocaleDateString("ru-RU") : "—"}</td><td className="px-2 py-1.5 font-mono">{traveler.passportSeries ?? "—"} {traveler.passportNumber ?? ""}</td><td className="px-2 py-1.5">{traveler.passportExpiry ? new Date(traveler.passportExpiry).toLocaleDateString("ru-RU") : "—"}</td><td className={`px-2 py-1.5 ${traveler.dataCompleteness === "COMPLETE" ? "text-emerald-700" : "text-amber-700"}`}>{traveler.dataCompleteness === "COMPLETE" ? dealText(locale, "Полные") : dealText(locale, "Неполные")}</td><td className="px-2 py-1.5">{!readOnly && <button type="button" onClick={() => setEditingTravelerId(traveler.id)} className="rounded border border-[#e5e2da] px-1.5 py-0.5 text-[10px] text-[#0f6b5f]">✎</button>}</td></tr>)}</tbody></table></div>}{canEditOrder && <div className="mt-2">{addingTraveler ? <OrderTravelerAddRow orderId={deal.orderId!} isFirst={orderTravelers.length === 0} customerName={deal.customerName} customerPhone={deal.customerPhone} onSaved={() => { setAddingTraveler(false); onRefresh(); }} onCancel={() => setAddingTraveler(false)} /> : <button type="button" onClick={() => setAddingTraveler(true)} className="rounded border border-[#0f6b5f] px-2 py-1 text-[10px] font-semibold text-[#0f6b5f]">+ {dealText(locale, "Добавить туриста")}</button>}</div>}</div></section>;
  }
  
  async function add() {
    if (!form.firstName.trim() || !form.lastName.trim() || !form.birthDate) { setError("Заполните имя, фамилию и дату рождения"); return; }
    if (!form.passportSeries.trim() || !form.passportNumber.trim()) { setError("Заполните серию и номер паспорта"); return; }
    setBusy(true); setError("");
    try {
      await api.post(`/requests/${deal.requestId}/travelers`, { firstName: form.firstName.trim(), lastName: form.lastName.trim(), birthDate: form.birthDate, citizenship: form.citizenship || null, passportSeries: form.passportSeries.trim(), passportNumber: form.passportNumber.trim(), passportExpiry: form.passportExpiry || null, position: requestTravelers.length + 1 });
      setForm({ firstName: "", lastName: "", phone: "", birthDate: "", passportSeries: "", passportNumber: "", passportExpiry: "", citizenship: "" });
      setSameAsClient(false);
      onRefresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <section className="rounded-xl border border-[#e5e2da] bg-white shadow-sm">
    <Header title={dealText(locale, "Туристы")} right={<span className={requestTravelers.length === expected ? "text-[11px] text-emerald-700" : "text-[11px] text-amber-700"}>{requestTravelers.length} из {expected}</span>} />
    <div className="space-y-3 p-3">
      {requestTravelers.length === 0 ? <Empty text="Туристы ещё не заполнены" /> : <div className="space-y-1">{requestTravelers.map((traveler) => <div key={traveler.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#f0eee8] bg-[#fbfaf7] p-2 text-[11px]"><span className="font-semibold">{traveler.position}. {traveler.lastName} {traveler.firstName}</span><span>{new Date(traveler.birthDate).toLocaleDateString("ru-RU")}</span><span className="text-[#667085]">{traveler.citizenship ?? "—"}</span><span className="font-mono text-[#667085]">{traveler.passportSeries ?? "—"} {traveler.passportNumber ?? ""}</span></div>)}</div>}
      {canFill ? <div className="space-y-2 rounded-lg border border-[#d9e6e1] bg-[#f2faf7] p-3">
        {requestTravelers.length === 0 && <label className="flex items-center gap-2 text-[11px] font-medium text-[#344054]"><input type="checkbox" checked={sameAsClient} onChange={(e) => setSameAsClient(e.target.checked)} />{dealText(locale, "Клиент является туристом")}</label>}
        <div className="grid gap-2 sm:grid-cols-3">
          <input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} placeholder={dealText(locale, "Фамилия")} disabled={sameAsClient} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px] disabled:bg-panel" />
          <input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} placeholder={dealText(locale, "Имя")} disabled={sameAsClient} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px] disabled:bg-panel" />
          <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder={dealText(locale, "Телефон")} disabled={sameAsClient} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px] disabled:bg-panel" />
          <label className="grid gap-0.5 text-[9px] text-[#98a2b3]">{dealText(locale, "Дата рождения")}<DateTextInput value={form.birthDate} onChange={(v) => setForm({ ...form, birthDate: v })} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px] text-[#344054]" /></label>
          <input value={form.citizenship} onChange={(e) => setForm({ ...form, citizenship: e.target.value })} placeholder={dealText(locale, "Гражданство")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><input value={form.passportSeries} onChange={(e) => setForm({ ...form, passportSeries: e.target.value })} placeholder={dealText(locale, "Серия паспорта")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" />
          <input value={form.passportNumber} onChange={(e) => setForm({ ...form, passportNumber: e.target.value })} placeholder={dealText(locale, "Номер паспорта")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" />
          <label className="grid gap-0.5 text-[9px] text-[#98a2b3]">{dealText(locale, "Срок паспорта")}<DateTextInput value={form.passportExpiry} onChange={(v) => setForm({ ...form, passportExpiry: v })} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px] text-[#344054]" /></label>
        </div>
        <button type="button" disabled={busy} onClick={() => void add()} className="rounded bg-[#0f6b5f] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Сохранение…") : dealText(locale, "Добавить туриста")}</button>
      </div> : requestTravelers.length < expected ? <p className="text-[11px] text-[#667085]">{dealText(locale, "Заполнение туристов станет доступно после подтверждения клиентом.")}</p> : null}
      {error && <div className="rounded bg-rose-50 px-2 py-1 text-[10px] text-rose-700">{error}</div>}
      <p className="text-[10px] text-[#98a2b3]">{dealText(locale, "Все туристы должны быть заполнены до конвертации заказа.")}</p>
    </div>
  </section>;
}

function OrderTravelerEditRow({ orderId, traveler, onSaved }: { orderId: string; traveler: { id: string; firstName: string; lastName: string; birthDate: string | null; citizenship: string | null; passportSeries: string | null; passportNumber: string | null; passportExpiry: string | null; dataCompleteness: string }; onSaved: () => void }) {
  const locale = useLocale();
  const [form, setForm] = React.useState({ firstName: traveler.firstName, lastName: traveler.lastName, birthDate: traveler.birthDate?.slice(0, 10) ?? "", citizenship: traveler.citizenship ?? "", passportSeries: traveler.passportSeries ?? "", passportNumber: traveler.passportNumber ?? "", passportExpiry: traveler.passportExpiry?.slice(0, 10) ?? "" });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  async function save() {
    setBusy(true); setError("");
    try {
      await api.patch(`/orders/${orderId}/travelers/${traveler.id}`, form);
      onSaved();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <div className="rounded-lg border border-[#e5e2da] bg-[#fbfaf7] p-2"><div className="grid gap-2 sm:grid-cols-4"><input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} placeholder={dealText(locale, "Фамилия")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} placeholder={dealText(locale, "Имя")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><label className="grid gap-0.5 text-[9px] text-[#98a2b3]">{dealText(locale, "Дата рождения")}<DateTextInput value={form.birthDate} onChange={(v) => setForm({ ...form, birthDate: v })} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /></label><input value={form.citizenship} onChange={(e) => setForm({ ...form, citizenship: e.target.value })} placeholder={dealText(locale, "Гражданство")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><input value={form.passportSeries} onChange={(e) => setForm({ ...form, passportSeries: e.target.value })} placeholder={dealText(locale, "Серия паспорта")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><input value={form.passportNumber} onChange={(e) => setForm({ ...form, passportNumber: e.target.value })} placeholder={dealText(locale, "Номер паспорта")} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /><label className="grid gap-0.5 text-[9px] text-[#98a2b3]">{dealText(locale, "Срок паспорта")}<DateTextInput value={form.passportExpiry} onChange={(v) => setForm({ ...form, passportExpiry: v })} className="rounded border border-[#e5e2da] px-2 py-1.5 text-[11px]" /></label><button type="button" disabled={busy} onClick={() => void save()} className="rounded bg-[#0f6b5f] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Сохранение…") : dealText(locale, "Сохранить")}</button></div>{error && <div className="mt-1 text-[10px] text-rose-700">{error}</div>}</div>;
}

function EditClientPaymentModal({ payment, onClose, onSaved }: { payment: any; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const [amount, setAmount] = React.useState(payment.amount);
  const [date, setDate] = React.useState(payment.date.slice(0, 10));
  const [method, setMethod] = React.useState(payment.method ?? "cash");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  async function save() { setBusy(true); setError(""); try { await api.patch(`/finance/payments/${payment.code}`, { amount, paidAt: date, paymentMethod: method }); onSaved(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onClick={onClose}><div className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}><h3 className="mb-1 text-base font-semibold">{dealText(locale, "Редактировать платёж клиента")}</h3><p className="mb-3 font-mono text-xs text-ink/60">{payment.code}</p><div className="grid gap-2"><label className="text-xs text-ink/60">{dealText(locale, "Сумма")}<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label><label className="text-xs text-ink/60">{dealText(locale, "Дата")}<DateTextInput value={date} onChange={(v) => setDate(v)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label><label className="text-xs text-ink/60">{dealText(locale, "Форма оплаты")}<select value={method} onChange={(e) => setMethod(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"><option value="cash">{dealText(locale, "Наличные")}</option><option value="card">{dealText(locale, "Карта")}</option><option value="bank_transfer">{dealText(locale, "Банковский перевод")}</option><option value="online">{dealText(locale, "Онлайн")}</option></select></label>{error && <div className="rounded bg-rose-50 px-2 py-1 text-xs text-rose-700">{error}</div>}<div className="mt-2 flex justify-end gap-2"><button type="button" onClick={onClose} className="rounded-lg border px-3 py-2 text-xs">{dealText(locale, "Отмена")}</button><button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-[#0f6b5f] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Сохранение…") : dealText(locale, "Сохранить")}</button></div></div></div></div>;
}

function EditSupplierPayoutModal({ payout, onClose, onSaved }: { payout: any; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const [amount, setAmount] = React.useState(payout.amount);
  const [date, setDate] = React.useState(payout.date.slice(0, 10));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  async function save() { setBusy(true); setError(""); try { await api.patch(`/finance/supplier-payments/${payout.code}`, { amount, occurredAt: date }); onSaved(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onClick={onClose}><div className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}><h3 className="mb-1 text-base font-semibold">{dealText(locale, "Редактировать расчёт с поставщиком")}</h3><p className="mb-3 font-mono text-xs text-ink/60">{payout.code}</p><div className="grid gap-2"><label className="text-xs text-ink/60">{dealText(locale, "Сумма")}<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label><label className="text-xs text-ink/60">{dealText(locale, "Дата")}<DateTextInput value={date} onChange={(v) => setDate(v)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label>{error && <div className="rounded bg-rose-50 px-2 py-1 text-xs text-rose-700">{error}</div>}<div className="mt-2 flex justify-end gap-2"><button type="button" onClick={onClose} className="rounded-lg border px-3 py-2 text-xs">{dealText(locale, "Отмена")}</button><button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-[#0f6b5f] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Сохранение…") : dealText(locale, "Сохранить")}</button></div></div></div></div>;
}

function HistoryTab({ deal }: { deal: DealRow }) {
  const locale = useLocale();
  const [items, setItems] = React.useState<Array<any>>([]);
  const [loading, setLoading] = React.useState(true);
  const actionLabels: Record<string, string> = { "requestCancellation": "Запрошена отмена заказа", "approveCancellation": "Отмена согласована", "rejectCancellation": "В отмене отказано", "cancel": "Заказ отменён", "reopen": "Заказ возвращён в работу", "reopened_invalid_close": "Закрытие отменено", "refund_processed": "Возврат получен", "payment_captured": "Оплата получена", "finance.cancellation.supplier_terms_saved": "Условия по поставщикам сохранены", "finance.refund.created": "Возврат создан", "finance.refund.approved": "Возврат согласован", "finance.refund.processed": "Возврат исполнен", "finance.refund.failed": "Возврат отклонён", "finance.settlement.confirmed": "Финансовое урегулирование подтверждено", "finance.settlement.approved": "Финансовое урегулирование утверждено", "finance.payment.edited": "Платёж клиента изменён", "finance.supplier_payment.edited": "Расчёт с поставщиком изменён", "finance.supplier_payment.confirmed": "Расчёт с поставщиком подтверждён", "finance.supplier_payment.created": "Расчёт с поставщиком создан", "finance.supplier_payment.cancelled": "Расчёт с поставщиком отменён", "finance.supplier_payment.allocation_reversed": "Распределение сторнировано", "finance.supplier_payment.allocated": "Распределение изменено", "finance.refund.edited": "Возврат изменён", "traveler_added": "Турист добавлен", "traveler_updated": "Данные туриста изменены", "traveler_removed": "Турист удалён", "created": "Создано", "updated": "Изменено", "process": "Заказ принят в работу", "markWaitingData": "Ожидает данные", "resumeProcessing": "Возвращён в работу", "confirm": "Заказ подтверждён", "final_confirm": "Данные туристов подтверждены", "order.returned_to_request": "Заказ возвращён в заявку", "order.updated": "Заказ изменён", "request.updated": "Заявка изменена" };
  const resourceLabels: Record<string, string> = { SupplierPayout: "Расчёт с поставщиком", Payment: "Платёж", Refund: "Возврат", Request: "Заявка", Order: "Заказ", Booking: "Бронь" };
  const valueLabels: Record<string, string> = { Confirmed: "Подтверждён", Customer: "Клиент", Accepted: "Принят", PROCESSED: "Исполнен", REQUESTED: "Запрошен", APPROVED: "Подтверждён", CANCELLED: "Отменён", FULFILLED: "Исполнен", COMPLETE: "Полные", INCOMPLETE: "Неполные" };
  const fieldLabels: Record<string, string> = { comment: "Комментарий", code: "Код", actor: "Пользователь", aznAmount: "Сумма, AZN", allocationCount: "Распределений", fromAmount: "Было", toAmount: "Стало", fromStatus: "Статус был", toStatus: "Статус стал", reason: "Причина" };
  function historyComment(text: string): string {
    const t = (value: string) => dealText(locale, value);
    if (text.startsWith("Запрошена отмена заказа:")) return `${t("Запрошена отмена заказа")}: ${text.slice("Запрошена отмена заказа:".length).trim()}`;
    if (text.startsWith("Закрытие отменено:")) {
      const m = text.match(/остаток\s+([\d.]+)\s+AZN/);
      return `${t("Закрытие отменено")}: ${t("у клиента остаток")} ${m?.[1] ?? ""} AZN — ${t("требуется возврат или признание доходом/штрафом")}`;
    }
    if (text.startsWith("Возврат получен")) return text.replace("Возврат получен", t("Возврат получен"));
    if (text.startsWith("Оплата получена")) return text.replace("Оплата получена", t("Оплата получена"));
    if (text.startsWith("Заявка конвертирована в заказ")) return text.replace("Заявка конвертирована в заказ", t("Заявка конвертирована в заказ"));
    if (text.startsWith("Клиент принял условия")) return text.replace("Клиент принял условия", t("Клиент принял условия"));
    if (text.startsWith("Поставщик:")) return text.replace("Поставщик:", t("Поставщик") + ":");
    return t(text);
  }
  function detailsText(details: any): string {
    if (!details || typeof details !== "object") return "—";
    return Object.entries(details).filter(([key]) => key !== "correlation").map(([key, value]) => `${dealText(locale, fieldLabels[key] ?? key)}: ${typeof value === "object" ? JSON.stringify(value) : key === "comment" ? historyComment(String(value)) : dealText(locale, valueLabels[String(value)] ?? String(value))}`).join(" · ");
  }
  React.useEffect(() => {
    let alive = true;
    api.get<any>(`/finance/deals/${deal.sequence}/history`).then((data) => {
      if (!alive) return;
      setItems((data.items ?? []).map((x: any) => ({ ...x, label: actionLabels[x.action] ?? x.action ?? dealText(locale, "Изменение"), actor: x.actorName && x.actorName !== "Система" ? x.actorName : (x.details?.actor ?? x.actorName ?? dealText(locale, "Система")) })));
    }).catch(() => { if (alive) setItems([]); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [deal.sequence]);
  if (loading) return <Empty text="Загрузка истории…" />;
  if (items.length === 0) return <Empty text="История изменений пуста" />;
  return <div className="overflow-x-auto"><table className="w-full min-w-[820px] text-left text-[10px]"><thead className="text-[#98a2b3]"><tr>{["Дата и время", "Кто", "Действие", "Объект", "Детали"].map((h) => <th key={h} className="px-2 py-1 font-medium">{dealText(locale, h)}</th>)}</tr></thead><tbody>{items.map((x, i) => <tr key={x.id ?? i} className="border-t border-[#f0eee8] align-top"><td className="px-2 py-1.5 whitespace-nowrap">{x.createdAt ? new Date(x.createdAt).toLocaleString(locale === "az" ? "az-AZ" : locale === "en" ? "en-GB" : "ru-RU") : "—"}</td><td className="px-2 py-1.5">{x.actor}</td><td className="px-2 py-1.5 font-medium">{dealText(locale, x.label)}</td><td className="px-2 py-1.5">{dealText(locale, resourceLabels[x.resource] ?? x.resource ?? "—")}</td><td className="px-2 py-1.5">{detailsText(x.details)}</td></tr>)}</tbody></table></div>;
}

function isAudioMessage(m: WhatsAppTimelineItem): boolean {
  if (!m.hasMedia || !m.mediaFilename) return false;
  if (m.mediaMime?.startsWith("audio/")) return true;
  return /\.(ogg|opus|mp3|m4a|wav|webm)$/i.test(m.mediaFilename);
}

function ClientChats({ deal, canSend }: { deal: DealRow; canSend: boolean }) {
  const locale = useLocale();
  const [rows, setRows] = React.useState<WhatsAppConversationRow[]>([]);
  const [selectedId, setSelectedId] = React.useState<string>("");
  const [timeline, setTimeline] = React.useState<WhatsAppTimelineItem[]>([]);
  const [text, setText] = React.useState("");
  const [upload, setUpload] = React.useState<WhatsAppUploadResult | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [threadLoading, setThreadLoading] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [error, setError] = React.useState("");
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  const loadRows = React.useCallback(async () => {
    try {
      const data = await api.get<WhatsAppConversationRow[]>("/whatsapp/conversations?limit=100");
      const digits = (deal.customerPhone ?? "").replace(/\D/g, "").slice(-9);
      setRows(data.filter((row) => row.customerId === deal.customerId || (digits.length > 0 && (row.canonicalPhone ?? row.remoteJid ?? "").replace(/\D/g, "").slice(-9) === digits)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [deal.customerId, deal.customerPhone]);

  const loadTimeline = React.useCallback(async (id: string, silent = false) => {
    if (!silent) setThreadLoading(true);
    try {
      const items = await api.get<WhatsAppTimelineItem[]>(`/whatsapp/conversations/${id}/messages`);
      setTimeline(items);
    } catch (e) {
      if (!silent) setError((e as Error).message);
    } finally {
      if (!silent) setThreadLoading(false);
    }
  }, []);

  React.useEffect(() => { void loadRows(); }, [loadRows]);

  React.useEffect(() => {
    if (rows.length === 0) { setSelectedId(""); setTimeline([]); return; }
    if (!selectedId || !rows.some((r) => r.id === selectedId)) {
      setSelectedId(rows[0].id);
    }
  }, [rows, selectedId]);

  React.useEffect(() => {
    if (selectedId) void loadTimeline(selectedId);
  }, [selectedId, loadTimeline]);

  React.useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadRows();
      if (selectedId) void loadTimeline(selectedId, true);
    }, 10_000);
    return () => clearInterval(timer);
  }, [loadRows, loadTimeline, selectedId]);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [timeline]);

  const selected = rows.find((r) => r.id === selectedId) ?? null;

  async function handleFile(file: File) {
    setUploading(true); setError("");
    try { setUpload(await uploadWhatsAppFile(file)); }
    catch (e) { setError((e as Error).message); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ""; }
  }

  async function handleSend() {
    if (!selected || sending || uploading) return;
    const body = text.trim();
    if (!body && !upload) { setError("Введите сообщение или прикрепите файл"); return; }
    setSending(true); setError("");
    try {
      await sendWhatsAppMessage({
        conversationId: selected.id,
        text: body,
        customerId: selected.customerId,
        phone: selected.canonicalPhone,
        uploadId: upload?.uploadId ?? null,
      });
      setText(""); setUpload(null);
      await Promise.all([loadTimeline(selected.id, true), loadRows()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  return <div className="rounded-xl border border-[#e5e2da] bg-white shadow-sm">
    <div className="flex items-center justify-between border-b border-[#f0eee8] px-3 py-2">
      <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-[#667085]"><span>💬</span>{dealText(locale, "Общение с клиентом")}</div>
      {rows.length > 0 && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[9px] font-medium text-emerald-700">{rows.length} {locale === "az" ? "söhbət" : `диалог${rows.length > 1 ? dealText(locale, "а") : ""}`}</span>}
    </div>
    <div className="p-3">
      {loading ? <div className="text-[10px] text-[#98a2b3]">{dealText(locale, "Загрузка диалогов…")}</div> : rows.length === 0 ? <div className="rounded-lg border border-dashed border-[#e5e2da] bg-[#fbfaf7] px-3 py-4 text-[10px] text-[#98a2b3]">{dealText(locale, "Диалогов WhatsApp по номеру")} {deal.customerPhone ?? "—"} {dealText(locale, "нет")}</div> : <>
        {rows.length > 1 && <select value={selectedId} onChange={(e) => setSelectedId(e.target.value)} className="mb-2 w-full rounded-lg border border-[#e5e2da] bg-white px-2 py-1.5 text-[11px]">
          {rows.map((r) => <option key={r.id} value={r.id}>{r.canonicalPhone ?? r.remoteJid}</option>)}
        </select>}
        <div ref={scrollRef} className="h-64 space-y-2 overflow-y-auto rounded-lg border border-[#f0eee8] bg-[#fbfaf7] p-2">
          {threadLoading ? <div className="text-[10px] text-[#98a2b3]">{dealText(locale, "Загрузка сообщений…")}</div> : timeline.length === 0 ? <div className="text-[10px] text-[#98a2b3]">{dealText(locale, "Сообщений пока нет")}</div> : timeline.map((m) => <div key={m.id} className={`max-w-[90%] rounded-lg px-2 py-1.5 text-[11px] ${m.direction === "OUTBOUND" ? "ml-auto bg-[#0f6b5f] text-white" : "bg-white text-[#344054] border border-[#e5e2da]"}`}>
            {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
            {m.hasMedia && m.mediaFilename && (isAudioMessage(m) ? <audio controls preload="none" src={whatsappMediaUrl(m.origin, m.id)} className="mt-1 block w-full max-w-[240px]" /> : <a href={whatsappMediaUrl(m.origin, m.id)} target="_blank" rel="noreferrer" className={`mt-1 block truncate underline ${m.direction === "OUTBOUND" ? "text-emerald-100" : "text-[#0f6b5f]"}`}>📎 {m.mediaFilename}</a>)}
            <div className={`mt-0.5 text-[9px] ${m.direction === "OUTBOUND" ? "text-emerald-100/80" : "text-[#98a2b3]"}`}>{new Date(m.occurredAt).toLocaleString("ru-RU")}</div>
          </div>)}
        </div>
        {error && <div className="mt-2 rounded bg-rose-50 px-2 py-1 text-[10px] text-rose-700">{error}</div>}
        {canSend ? <div className="mt-2 space-y-1.5">
          {upload && <div className="flex items-center justify-between rounded bg-[#f0eee8] px-2 py-1 text-[10px]"><span className="truncate">📎 {upload.filename}</span><button type="button" onClick={() => setUpload(null)} className="text-rose-600">×</button></div>}
          <div className="flex items-end gap-1.5">
            <input ref={fileRef} type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleFile(f); }} />
            <button type="button" disabled={uploading || sending} onClick={() => fileRef.current?.click()} className="rounded-lg border border-[#e5e2da] px-2 py-2 text-[11px] text-[#667085] disabled:opacity-50" title={dealText(locale, "Прикрепить файл")}>{uploading ? "…" : "📎"}</button>
            <textarea value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void handleSend(); } }} rows={2} placeholder={dealText(locale, "Введите сообщение…")} className="min-h-[42px] flex-1 resize-none rounded-lg border border-[#e5e2da] px-2 py-1.5 text-[11px] outline-none focus:border-[#0f6b5f]" />
            <button type="button" disabled={sending || uploading || (!text.trim() && !upload)} onClick={() => void handleSend()} className="rounded-lg bg-[#0f6b5f] px-3 py-2 text-[11px] font-semibold text-white disabled:opacity-50">{sending ? "…" : dealText(locale, "Отправить")}</button>
          </div>
        </div> : <div className="mt-2 text-[10px] text-[#98a2b3]">{dealText(locale, "Нет права на отправку сообщений")}</div>}
      </>}
    </div>
  </div>;
}
function EditRefundModal({ refund, onClose, onSaved }: { refund: any; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const [amount, setAmount] = React.useState(refund.amount);
  const [reason, setReason] = React.useState(refund.reason ?? "");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  async function save() { setBusy(true); setError(""); try { await api.patch(`/finance/refunds/${refund.code}`, { amount, reason }); onSaved(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onClick={onClose}><div className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}><h3 className="mb-1 text-base font-semibold">{dealText(locale, "Редактировать возврат")}</h3><p className="mb-3 font-mono text-xs text-ink/60">{refund.code}</p><div className="grid gap-2"><label className="text-xs text-ink/60">{dealText(locale, "Сумма")}<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label><label className="text-xs text-ink/60">{dealText(locale, "Причина")}<textarea value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label>{error && <div className="rounded bg-rose-50 px-2 py-1 text-xs text-rose-700">{error}</div>}<div className="mt-2 flex justify-end gap-2"><button type="button" onClick={onClose} className="rounded-lg border px-3 py-2 text-xs">{dealText(locale, "Отмена")}</button><button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-[#0f6b5f] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Сохранение…") : dealText(locale, "Сохранить")}</button></div></div></div></div>;
}

function OrderTravelerAddRow({ orderId, isFirst, customerName, customerPhone, onSaved, onCancel }: { orderId: string; isFirst: boolean; customerName: string | null; customerPhone: string | null; onSaved: () => void; onCancel: () => void }) {
  const locale = useLocale();
  const [form, setForm] = React.useState({ firstName: "", lastName: "", birthDate: "", citizenship: "", passportSeries: "", passportNumber: "", passportExpiry: "" });
  const [sameAsClient, setSameAsClient] = React.useState(isFirst);
  React.useEffect(() => {
    if (!isFirst || !sameAsClient) return;
    const parts = (customerName ?? "").trim().split(/\s+/).filter(Boolean);
    setForm((f) => ({ ...f, firstName: parts[0] ?? "", lastName: parts.slice(1).join(" ") || parts[0] || "" }));
  }, [sameAsClient, customerName, isFirst]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  async function save() {
    if (!form.firstName.trim() || !form.lastName.trim()) { setError("Укажите имя и фамилию"); return; }
    setBusy(true); setError("");
    try { await api.post(`/orders/${orderId}/travelers`, form); onSaved(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <div className="rounded-lg border border-[#d9e6e1] bg-[#f2faf7] p-2">{isFirst && <label className="mb-2 flex items-center gap-2 text-[11px] font-medium text-[#344054]"><input type="checkbox" checked={sameAsClient} onChange={(e) => setSameAsClient(e.target.checked)} />{dealText(locale, "Клиент является туристом")}</label>}<div className="grid gap-2 sm:grid-cols-4"><input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} placeholder={dealText(locale, "Фамилия")} disabled={sameAsClient} className="rounded border px-2 py-1.5 text-[11px] disabled:bg-panel" /><input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} placeholder={dealText(locale, "Имя")} disabled={sameAsClient} className="rounded border px-2 py-1.5 text-[11px] disabled:bg-panel" /><input value={form.citizenship} onChange={(e) => setForm({ ...form, citizenship: e.target.value })} placeholder={dealText(locale, "Гражданство")} className="rounded border px-2 py-1.5 text-[11px]" /><label className="grid gap-0.5 text-[9px] text-[#98a2b3]">{dealText(locale, "Дата рождения")}<DateTextInput value={form.birthDate} onChange={(v) => setForm({ ...form, birthDate: v })} className="rounded border px-2 py-1.5 text-[11px]" /></label><input value={form.passportSeries} onChange={(e) => setForm({ ...form, passportSeries: e.target.value })} placeholder={dealText(locale, "Серия паспорта")} className="rounded border px-2 py-1.5 text-[11px]" /><input value={form.passportNumber} onChange={(e) => setForm({ ...form, passportNumber: e.target.value })} placeholder={dealText(locale, "Номер паспорта")} className="rounded border px-2 py-1.5 text-[11px]" /><label className="grid gap-0.5 text-[9px] text-[#98a2b3]">{dealText(locale, "Срок паспорта")}<DateTextInput value={form.passportExpiry} onChange={(v) => setForm({ ...form, passportExpiry: v })} className="rounded border px-2 py-1.5 text-[11px]" /></label><div className="flex gap-1"><button type="button" disabled={busy} onClick={() => void save()} className="rounded bg-[#0f6b5f] px-2 py-1.5 text-[10px] font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Сохранение…") : dealText(locale, "Сохранить")}</button><button type="button" onClick={onCancel} className="rounded border px-2 py-1.5 text-[10px]">{dealText(locale, "Отмена")}</button></div></div>{error && <div className="mt-1 text-[10px] text-rose-700">{error}</div>}</div>;
}

function SupplierDebtWriteOffModal({ deal, onClose, onSaved }: { deal: DealRow; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const [amount, setAmount] = React.useState(deal.supplierDebt);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  async function save() {
    if (!reason.trim()) { setError("Укажите причину"); return; }
    setBusy(true); setError("");
    try { await api.post(`/orders/${deal.orderId}/financial-settlement/write-off-supplier-debt`, { amount, reason: reason.trim() }); onSaved(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onClick={onClose}><div className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}><h3 className="mb-1 text-base font-semibold">{dealText(locale, "Списание долгов")}</h3><p className="mb-3 text-xs text-ink/60">{dealText(locale, "Долг:")} {money(deal.supplierDebt, deal.currency)}</p><div className="grid gap-2"><label className="text-xs text-ink/60">{dealText(locale, "Сумма")}<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label><label className="text-xs text-ink/60">{dealText(locale, "Причина")}<textarea value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label>{error && <div className="rounded bg-rose-50 px-2 py-1 text-xs text-rose-700">{error}</div>}<div className="mt-2 flex justify-end gap-2"><button type="button" onClick={onClose} className="rounded-lg border px-3 py-2 text-xs">{dealText(locale, "Отмена")}</button><button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-[#0f6b5f] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Сохранение…") : dealText(locale, "Списать")}</button></div></div></div></div>;
}

function ClientDebtWriteOffModal({ deal, onClose, onSaved }: { deal: DealRow; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const [amount, setAmount] = React.useState(deal.clientDebt);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  async function save() {
    if (!reason.trim()) { setError("Укажите причину"); return; }
    setBusy(true); setError("");
    try { await api.post(`/orders/${deal.orderId}/financial-settlement/write-off-client-debt`, { amount, reason: reason.trim() }); onSaved(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onClick={onClose}><div className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}><h3 className="mb-1 text-base font-semibold">{dealText(locale, "Списание долга туриста")}</h3><p className="mb-3 text-xs text-ink/60">{dealText(locale, "Долг:")} {money(deal.clientDebt, deal.currency)}</p><div className="grid gap-2"><label className="text-xs text-ink/60">{dealText(locale, "Сумма")}<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label><label className="text-xs text-ink/60">{dealText(locale, "Причина")}<textarea value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label>{error && <div className="rounded bg-rose-50 px-2 py-1 text-xs text-rose-700">{error}</div>}<div className="mt-2 flex justify-end gap-2"><button type="button" onClick={onClose} className="rounded-lg border px-3 py-2 text-xs">{dealText(locale, "Отмена")}</button><button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-[#0f6b5f] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Сохранение…") : dealText(locale, "Списать")}</button></div></div></div></div>;
}

function CancellationTab({ deal, onSaved }: { deal: DealRow; onSaved: () => void }) {
  const user = useCurrentUser();
  const locale = useLocale();
  const canApproveCancellation = Boolean(user?.permissions.includes("finance.settlement.approve"));
  const reasons = [
    ["CUSTOMER_FAULT", "Вина туриста"], ["SUPPLIER_FAULT", "Вина поставщика"],
    ["NAVITRAVEL_FAULT", "Вина Navitravel"], ["FORCE_MAJEURE", "Форс-мажор"],
    ["MUTUAL_AGREEMENT", "Взаимное соглашение"],
  ];
  const [reason, setReason] = React.useState("CUSTOMER_FAULT");
  const [clientPenalty, setClientPenalty] = React.useState("0");
  const [supplierPenalty, setSupplierPenalty] = React.useState("0");
  const [preview, setPreview] = React.useState<any>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [terms, setTerms] = React.useState<Array<any>>([]);
  const [approval, setApproval] = React.useState<any>(null);
  React.useEffect(() => {
    if (!deal.orderId) return;
    api.get<any>(`/orders/${deal.orderId}/cancellation/approval`).then((row) => {
      setApproval(row);
      if (row?.status === "PENDING" && row.input) {
        if (row.input.clientPenaltyAmount != null) setClientPenalty(String(row.input.clientPenaltyAmount));
        if (row.input.supplierPenaltyAmount != null) setSupplierPenalty(String(row.input.supplierPenaltyAmount));
        if (row.input.cancellationReason) setReason(String(row.input.cancellationReason));
      }
    }).catch(() => undefined);
    api.get<any[]>(`/orders/${deal.orderId}/cancellation/supplier-terms`).then((rows) => {
      if (rows.length > 0) setTerms(rows);
      else {
        const map = new Map<string, any>();
        for (const p of deal.payouts) {
          const key = p.supplierName ?? p.supplierCode ?? "supplier";
          if (!map.has(key)) map.set(key, { supplierCode: p.supplierCode, supplierName: p.supplierName ?? p.supplierCode, serviceTitle: deal.services[0]?.title ?? "—", paidAmount: p.amount, supplierPenalty: "0", supplierRefundAgreed: "0", supplierRefundActual: "0", clientRefundAgreed: "0", clientRefundActual: "0" });
        }
        setTerms([...map.values()]);
      }
    }).catch(() => undefined);
  }, [deal.orderId, deal.payouts, deal.services]);
  async function saveTerms() {
    if (!deal.orderId) return;
    setBusy(true); setError("");
    try { setTerms(await api.put<any[]>(`/orders/${deal.orderId}/cancellation/supplier-terms`, { terms })); setNotice("Условия по поставщикам сохранены"); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  if (!deal.orderId) return <Empty text="Сначала создайте заказ" />;
  const platformPenalty = (Math.round((Number(clientPenalty) - Number(supplierPenalty)) * 100) / 100).toFixed(2);
  const body = { cancellationReason: reason, finalCustomerLiability: clientPenalty, clientPenaltyAmount: clientPenalty, supplierPenaltyAmount: supplierPenalty, penaltyAmount: clientPenalty, supplierPenaltyShare: supplierPenalty, platformPenaltyShare: platformPenalty, reason: reasons.find(([k]) => k === reason)?.[1] ?? dealText(locale, "Отмена") };
  async function calculate() {
    const money = /^\d+(\.\d{1,2})?$/;
    if (!money.test(clientPenalty) || !money.test(supplierPenalty)) {
      setError("Введите штрафы в формате 0.00 — без пустых значений и лишних символов");
      return;
    }
    setBusy(true); setError("");
    try { setPreview(await api.post(`/orders/${deal.orderId}/financial-settlement/preview`, body)); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function submit() {
    setBusy(true); setError("");
    try { const result = await api.post<any>(`/orders/${deal.orderId}/cancellation/submit`, body); setApproval(result); setNotice("Расчёт отправлен на утверждение"); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function approve() {
    setBusy(true); setError("");
    try { await api.post(`/orders/${deal.orderId}/cancellation/approve`, {}); setNotice("Расчёт утверждён"); onSaved(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function reject() {
    const reason = window.prompt("Причина отклонения") ?? "";
    if (!reason.trim()) return;
    setBusy(true); setError("");
    try { await api.post(`/orders/${deal.orderId}/cancellation/reject`, { reason }); setNotice("Расчёт отклонён"); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <div className="grid gap-3 lg:grid-cols-2">
    <div className="space-y-2 rounded-lg border border-[#e5e2da] p-3">
      <div className="flex items-center justify-between"><div className="text-[10px] font-semibold uppercase text-[#667085]">{dealText(locale, "Условия отмены")}</div>{approval && <span className={`rounded-full border px-2 py-0.5 text-[9px] font-semibold ${approval.status === "APPROVED" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : approval.status === "REJECTED" ? "border-rose-200 bg-rose-50 text-rose-700" : "border-amber-200 bg-amber-50 text-amber-700"}`}>{approval.status}</span>}</div>
      <label className="grid gap-1 text-[11px]">{dealText(locale, "Причина")}<select value={reason} onChange={(e) => setReason(e.target.value)} className="rounded border px-2 py-1.5">{reasons.map(([k, v]) => <option key={k} value={k}>{dealText(locale, v)}</option>)}</select></label>
      <label className="grid gap-1 text-[11px]">{dealText(locale, "Штраф туриста")}<input value={clientPenalty} onChange={(e) => setClientPenalty(e.target.value.replace(/\s/g, "").replace(",", ".").replace(/[^\d.]/g, ""))} inputMode="decimal" className="rounded border px-2 py-1.5" /></label>
      <label className="grid gap-1 text-[11px]">{dealText(locale, "Штраф от поставщика")}<input value={supplierPenalty} onChange={(e) => setSupplierPenalty(e.target.value.replace(/\s/g, "").replace(",", ".").replace(/[^\d.]/g, ""))} inputMode="decimal" className="rounded border px-2 py-1.5" /></label>
      <div className="flex gap-2"><button type="button" disabled={busy} onClick={() => void calculate()} className="rounded bg-[#0f6b5f] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50">{dealText(locale, "Рассчитать")}</button><button type="button" disabled={busy || !preview || approval?.status === "PENDING"} onClick={() => void submit()} className="rounded border border-[#0f6b5f] px-3 py-1.5 text-[11px] font-semibold text-[#0f6b5f] disabled:opacity-50">{approval?.status === "PENDING" ? dealText(locale, "Ожидает утверждения") : dealText(locale, "На утверждение")}</button>{canApproveCancellation && <button type="button" disabled={busy} onClick={() => void approve()} className="rounded bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50">{dealText(locale, "Утвердить")}</button>}<button type="button" disabled={busy} onClick={() => void reject()} className="rounded border border-rose-300 px-3 py-1.5 text-[11px] font-semibold text-rose-600 disabled:opacity-50">{dealText(locale, "Отклонить")}</button></div>
      {error && <div className="rounded bg-rose-50 px-2 py-1 text-[10px] text-rose-700">{error}</div>}{notice && <div className="rounded bg-emerald-50 px-2 py-1 text-[10px] text-emerald-700">{notice}</div>}
    </div>
    <div className="space-y-1 rounded-lg border border-[#e5e2da] p-3 text-[11px]">
      <div className="text-[10px] font-semibold uppercase text-[#667085]">{dealText(locale, "Предварительный расчёт")}</div>
      {preview ? <>{[["Получено от туриста", preview.capturedAmount], ["Штраф туриста", preview.clientPenaltyAmount], ["Возврат туристу", preview.remainingToRefund], ["Штраф от поставщика", preview.supplierPenaltyAmount], ["Финансовый результат", preview.cancellationResult], ["Статус", preview.status]].map(([k, v]) => <div key={String(k)} className="flex justify-between border-b border-[#f0eee8] py-1"><span className="text-[#667085]">{dealText(locale, String(k))}</span><span className="font-mono">{String(v ?? "—")}</span></div>)}</> : <div className="text-[#98a2b3]">{dealText(locale, "Введите суммы и нажмите «Рассчитать»")}</div>}
    </div>
    <div className="space-y-2 rounded-lg border border-[#e5e2da] p-3 lg:col-span-2">
      <div className="flex items-center justify-between"><div className="text-[10px] font-semibold uppercase text-[#667085]">{dealText(locale, "Расчёты по поставщикам")}</div><button type="button" disabled={busy || terms.length === 0} onClick={() => void saveTerms()} className="rounded border border-[#0f6b5f] px-3 py-1.5 text-[11px] font-semibold text-[#0f6b5f] disabled:opacity-50">{dealText(locale, "Сохранить условия")}</button></div>
      {terms.length === 0 ? <div className="text-[11px] text-[#98a2b3]">{dealText(locale, "Нет расчётов с поставщиками")}</div> : <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-[10px]"><thead className="text-[#98a2b3]"><tr>{["Поставщик", "Услуга", "Оплачено", "Штраф", "Возврат согласован", "Возврат получен"].map((h) => <th key={h} className="px-1 py-1 font-medium">{dealText(locale, h)}</th>)}</tr></thead><tbody>{terms.map((x, i) => <tr key={i} className="border-t border-[#f0eee8]"><td className="px-1 py-1">{x.supplierName ?? x.supplierCode}</td><td className="px-1 py-1">{x.serviceTitle}</td><td className="px-1 py-1"><input value={x.paidAmount} onChange={(e) => setTerms(terms.map((r, j) => j === i ? { ...r, paidAmount: e.target.value } : r))} className="w-20 rounded border px-1 py-0.5" /></td><td className="px-1 py-1"><input value={x.supplierPenalty} onChange={(e) => setTerms(terms.map((r, j) => j === i ? { ...r, supplierPenalty: e.target.value } : r))} className="w-20 rounded border px-1 py-0.5" /></td><td className="px-1 py-1"><input value={x.supplierRefundAgreed} onChange={(e) => setTerms(terms.map((r, j) => j === i ? { ...r, supplierRefundAgreed: e.target.value } : r))} className="w-20 rounded border px-1 py-0.5" /></td><td className="px-1 py-1"><input value={x.supplierRefundActual} onChange={(e) => setTerms(terms.map((r, j) => j === i ? { ...r, supplierRefundActual: e.target.value } : r))} className="w-20 rounded border px-1 py-0.5" /></td></tr>)}</tbody></table></div>}
    </div>
  </div>;
}

function RequestCancellationModal({ orderId, onClose, onSaved }: { orderId: string; onClose: () => void; onSaved: () => void }) {
  const locale = useLocale();
  const reasons = [
    ["CUSTOMER_FAULT", "По вине туриста", "Заявление туриста об отказе, переписка, уведомление"],
    ["SUPPLIER_FAULT", "По вине поставщика", "Письмо поставщика об отмене бронирования"],
    ["NAVITRAVEL_FAULT", "По вине Navitravel", "Внутренний акт или служебная записка"],
    ["FORCE_MAJEURE", "Форс-мажор", "Официальное подтверждение обстоятельств"],
    ["MUTUAL_AGREEMENT", "Взаимное соглашение", "Соглашение об отмене"],
  ];
  const [reason, setReason] = React.useState("CUSTOMER_FAULT");
  const [comment, setComment] = React.useState("");
  const [docLink, setDocLink] = React.useState("");
  const [docSource, setDocSource] = React.useState("");
  const [docComment, setDocComment] = React.useState("");
  const [file, setFile] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const selected = reasons.find(([k]) => k === reason);
  async function submit() {
    if (!comment.trim()) { setError("Укажите комментарий"); return; }
    setBusy(true); setError("");
    try {
      const details = [
        `комментарий: ${comment.trim()}`,
        docSource.trim() ? `источник: ${docSource.trim()}` : "",
        docLink.trim() ? `ссылка: ${docLink.trim()}` : "",
        docComment.trim() ? `документ: ${docComment.trim()}` : "",
        file ? `файл: ${file}` : "",
      ].filter(Boolean).join("|");
      await api.patch(`/orders/${orderId}`, { action: "requestCancellation", reason: `${reason}|${details}` });
      onSaved();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onClick={onClose}><div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}><h3 className="mb-1 text-base font-semibold">{dealText(locale, "Инициировать отмену")}</h3><p className="mb-3 text-xs text-ink/60">{dealText(locale, "Заказ перейдёт в статус «Отмена запрошена» и потребует согласования.")}</p>
    <div className="mb-3 overflow-hidden rounded-lg border border-[#e5e2da]"><table className="w-full text-left text-[11px]"><thead className="bg-[#fbfaf7] text-[#667085]"><tr><th className="px-2 py-1.5 font-medium">{dealText(locale, "Причина отмены")}</th><th className="px-2 py-1.5 font-medium">{dealText(locale, "Что может подтвердить")}</th></tr></thead><tbody>{reasons.map(([k, label, doc]) => <tr key={k} className={`border-t border-[#f0eee8] ${reason === k ? "bg-amber-50" : ""}`}><td className="px-2 py-1.5 font-medium">{label}</td><td className="px-2 py-1.5 text-[#667085]">{doc}</td></tr>)}</tbody></table></div>
    <div className="grid gap-2"><label className="text-xs text-ink/60">{dealText(locale, "Причина")}<select value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm">{reasons.map(([k, v]) => <option key={k} value={k}>{dealText(locale, v)}</option>)}</select></label>
    <label className="text-xs text-ink/60">{dealText(locale, "Комментарий менеджера")}<textarea value={comment} onChange={(e) => setComment(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" /></label>
    <div className="rounded-lg border border-[#e5e2da] p-2"><div className="mb-1 text-[10px] font-semibold uppercase text-[#667085]">{dealText(locale, "Подтверждающие документы")} <span className="font-normal normal-case">{dealText(locale, "(необязательно)")}</span></div><div className="grid gap-2 sm:grid-cols-2"><label className="text-[11px] text-ink/60">{dealText(locale, "Файл (PDF, Word, изображение)")}<input type="file" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp" onChange={(e) => setFile(e.target.files?.[0]?.name ?? "")} className="mt-1 block w-full text-[10px]" /></label><label className="text-[11px] text-ink/60">{dealText(locale, "Ссылка на документ")}<input value={docLink} onChange={(e) => setDocLink(e.target.value)} placeholder="Google Drive, Dropbox…" className="mt-1 w-full rounded border px-2 py-1.5 text-[11px]" /></label><label className="text-[11px] text-ink/60">{dealText(locale, "Источник документа")}<input value={docSource} onChange={(e) => setDocSource(e.target.value)} placeholder={dealText(locale, "Клиент, поставщик, внутренний")} className="mt-1 w-full rounded border px-2 py-1.5 text-[11px]" /></label><label className="text-[11px] text-ink/60">{dealText(locale, "Комментарий к документу")}<input value={docComment} onChange={(e) => setDocComment(e.target.value)} className="mt-1 w-full rounded border px-2 py-1.5 text-[11px]" /></label></div></div>
    {selected && <div className="rounded bg-panel px-2 py-1 text-[10px] text-ink/60">Рекомендуемое подтверждение: {selected[2]}. Если документа нет, зафиксируйте устное обращение в комментарии.</div>}
    {error && <div className="rounded bg-rose-50 px-2 py-1 text-xs text-rose-700">{error}</div>}<div className="mt-2 flex justify-end gap-2"><button type="button" onClick={onClose} className="rounded-lg border px-3 py-2 text-xs">{dealText(locale, "Отмена")}</button><button type="button" disabled={busy} onClick={() => void submit()} className="rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? dealText(locale, "Отправка…") : dealText(locale, "Запросить отмену")}</button></div></div></div></div>;
}