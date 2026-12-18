"use client";

/**
 * CreatePaymentForm — modal создания платежа (Payments registry / Order detail /
 * Booking detail), implementation prompt §2/§8 + MULTI/PARTIAL §7.
 *
 * Backend contract: POST /api/v1/finance/payments
 *   { orderId, amount?, reason (1..255, required), paymentMethod?, initialNote? }
 * «Сумма платежа» РЕДАКТИРУЕМОЕ (MULTI/PARTIAL): default = «доступно к созданию»
 * (due − reserved, GET /orders/:id: dueAmount/reservedAmount), readonly-строки
 * Стоимость/Оплачено/Осталось, клиентская валидация 0 < amount ≤ available ≤2dp,
 * сервер — authority (422 due-guard).
 * currency — server-owned (frozen Order snapshot), frontend его не отправляет
 * и не отправляет bookingId (Payment принадлежит Order).
 *
 * States (§8): idle → loading (selector) → submitting → success (+error).
 * Submit disabled во время отправки — два POST из одного действия невозможны.
 * POST идёт с обязательным Idempotency-Key (Step 2.12H, @Idempotent
 * "payment.create"): ключ стабилен для одинакового payload внутри сессии
 * диалога, обновляется при изменении payload/переоткрытии.
 */

import { useEffect, useRef, useState } from "react";
import { t, ti, useLocale, LOCALE_TAGS } from "@/lib/i18n";
import { api } from "@/lib/api";
import {
  PAYMENT_METHODS,
  availableToCreate,
  createPayment,
  fetchOrderFinancials,
  fetchPayableOrdersForSelect,
  isValidPaymentAmount,
  newPaymentIdempotencyKey,
  paymentCreateErrorKey,
  type CreatedPayment,
  type CreatePaymentInput,
  type OrderFinancials,
  type PaymentMethod,
} from "@/lib/payments";
import type { Order } from "@/lib/api";

/** Fixed order context (Order/Booking detail) — заказ нельзя заменить. */
export interface PaymentFormPresetOrder {
  id: string;
  label: string;
  amount: string | null;
  currency: string | null;
}

type Phase = "idle" | "submitting" | "success";

const inputCls =
  "w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink outline-none transition focus:border-brand focus:ring-2 focus:ring-brand disabled:cursor-not-allowed disabled:bg-panel disabled:text-ink/60";
const labelCls = "mb-1 block text-xs font-semibold uppercase tracking-wide text-ink/60";

function fmtMoney(amount: string | null | undefined, currency: string | null | undefined, locale: "ru" | "az" | "en"): string {
  if (amount == null || amount === "") return "—";
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${amount} ${currency ?? ""}`.trim();
  return `${value.toLocaleString(LOCALE_TAGS[locale], { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency ?? ""}`.trim();
}

export default function CreatePaymentForm({
  open,
  onClose,
  presetOrder,
  onCreated,
  defaultDirection = "INCOME",
}: {
  open: boolean;
  onClose: () => void;
  /** Фиксированный контекст заказа (Order/Booking detail); без него — селект. */
  presetOrder?: PaymentFormPresetOrder | null;
  onCreated?: (payment?: CreatedPayment) => void;
  /** Refund action opens the expense tab; regular payment opens income. */
  defaultDirection?: "INCOME" | "EXPENSE";
}) {
  const locale = useLocale();

  const [phase, setPhase] = useState<Phase>("idle");
  const [orders, setOrders] = useState<Order[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [orderId, setOrderId] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const [direction, setDirection] = useState<"INCOME" | "EXPENSE">(defaultDirection);
  const [refundPayments, setRefundPayments] = useState<Array<{ id: string; code: string; amount: string; status: string }>>([]);
  const [clientPayments, setClientPayments] = useState<Array<{ id: string; code: string; amount: string; status: string }>>([]);
  const [clientRefunds, setClientRefunds] = useState<Array<{ id: string; paymentId?: string | null; amount: string; status: string }>>([]);
  const [refundPaymentId, setRefundPaymentId] = useState("");
  const [reason, setReason] = useState("");
  const [initialNote, setInitialNote] = useState("");
  // MULTI/PARTIAL: редактируемая сумма + финансовый контекст заказа.
  const [amount, setAmount] = useState("");
  const amountTouchedRef = useRef(false);
  const [financials, setFinancials] = useState<OrderFinancials | null>(null);
  const [financialsLoading, setFinancialsLoading] = useState(false);
  const [financialsError, setFinancialsError] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Idempotency-Key (2.12H): стабилен для ОДИНАКОВОГО payload внутри сессии
  // диалога (retry после сетевой ошибки = replay, не дубль); меняется при
  // любом изменении payload (иначе 409 divergent) и при переоткрытии.
  const idemRef = useRef<{ sig: string; key: string } | null>(null);

  // Состояние формы (детерминированное значение контекста, не объект —
  // чтобы parent-re-render с новым литералом presetOrder не сбрасывал ввод).
  const presetId = presetOrder?.id ?? null;
  const presetAmount = presetOrder?.amount ?? null;
  const presetCurrency = presetOrder?.currency ?? null;
  const presetLabel = presetOrder?.label ?? null;

  // Сброс при каждом открытии (или смене фиксированного контекста заказа).
  useEffect(() => {
    if (!open) return;
    setPhase("idle");
    setOrderId(presetId ?? "");
    setPaymentMethod("cash");
    setDirection(defaultDirection);
    setRefundPayments([]);
    setClientPayments([]);
    setClientRefunds([]);
    setRefundPaymentId("");
    setReason("");
    setInitialNote("");
    setAmount("");
    amountTouchedRef.current = false;
    setFinancials(null);
    setFinancialsLoading(false);
    setFinancialsError(false);
    setErrorKey(null);
    setErrorMessage(null);
    idemRef.current = null;
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, [open, presetId]);

  // Финансовый контекст заказа (MULTI/PARTIAL): GET /orders/:id → total/paid/
  // due/reserved; default редактируемого поля = «доступно» (due − reserved,
  // зеркало серверского due-guard) — не затирает ввод пользователя.
  const activeOrderId = (presetOrder?.id ?? orderId).trim();
  useEffect(() => {
    if (!open || !activeOrderId) {
      setFinancials(null);
      setFinancialsLoading(false);
      setFinancialsError(false);
      return;
    }
    let alive = true;
    amountTouchedRef.current = false;
    setFinancials(null);
    setFinancialsError(false);
    setFinancialsLoading(true);
    fetchOrderFinancials(activeOrderId)
      .then((f) => {
        if (!alive) return;
        setFinancials(f);
        // Immediate default from the server due (refund-aware in the canonical
        // DTO); the derived effect below also accounts for refund rows.
        const available = availableToCreate(f);
        setAmount((prev) => (amountTouchedRef.current || available == null ? prev : available));
      })
      .catch(() => {
        if (alive) setFinancialsError(true);
      })
      .finally(() => {
        if (alive) setFinancialsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, activeOrderId]);

  // Client payments for the actual paid/income display and refund source.
  useEffect(() => {
    if (!open || !activeOrderId) return;
    let alive = true;
    api.get<{
      payments?: { payments?: Array<{ id: string; code: string; amount: string; status: string }> };
      refunds?: { refunds?: Array<{ id: string; paymentId?: string | null; amount: string; status: string }> };
    }>(
      `/orders/${activeOrderId}/financial-history`,
    ).then((result) => {
      if (!alive) return;
      const all = result.payments?.payments ?? [];
      setClientPayments(all);
      setClientRefunds(result.refunds?.refunds ?? []);
      const captured = all.filter((payment) => payment.status === "CAPTURED");
      setRefundPayments(captured);
      setRefundPaymentId((current) => current || captured[0]?.id || "");
    }).catch(() => {
      if (alive) {
        setClientPayments([]);
        setClientRefunds([]);
        setRefundPayments([]);
      }
    });
    return () => { alive = false; };
  }, [open, activeOrderId]);

  const actualPaid = clientPayments
    .filter((payment) => ["CAPTURED", "PENDING", "AUTHORIZED"].includes(payment.status))
    .reduce((sum, payment) => sum + Number(payment.amount), 0);
  const capturedPaid = clientPayments
    .filter((payment) => payment.status === "CAPTURED")
    .reduce((sum, payment) => sum + Number(payment.amount), 0);
  const displayedPaid = actualPaid > 0 ? actualPaid : Number(financials?.paidAmount ?? 0);
  const historyRefunded = clientRefunds
    .filter((refund) => refund.status === "PROCESSED")
    .reduce((sum, refund) => sum + Number(refund.amount), 0);
  const activeRefunded = clientRefunds
    .filter((refund) => ["REQUESTED", "APPROVED", "PROCESSED"].includes(refund.status))
    .reduce((sum, refund) => sum + Number(refund.amount), 0);
  const displayedRefunded = Math.max(historyRefunded, Number(financials?.refundedAmount ?? 0));
  const displayedTotal = Number(financials?.amount ?? 0);
  const netPaid = Math.max(0, displayedPaid - displayedRefunded);
  const displayedDue = Math.max(0, displayedTotal - netPaid);
  const reservedAmount = Number(financials?.reservedAmount ?? 0);
  const availableToPay = Math.max(0, displayedDue - reservedAmount);
  const refundableAmount = Math.max(0, (capturedPaid > 0 ? capturedPaid : displayedPaid) - activeRefunded);

  // Default «Сумма платежа» = остаток долга клиента с учётом возвратов и
  // активных (зарезервированных) платежей.
  // Не перетираем значение, если пользователь уже редактировал поле.
  useEffect(() => {
    if (!open || !financials || amountTouchedRef.current) return;
    if (direction === "EXPENSE") {
      setAmount(refundableAmount.toFixed(2));
      return;
    }
    setAmount(availableToPay.toFixed(2));
  }, [open, financials, direction, refundPaymentId, availableToPay, refundableAmount]);

  // Order selector source (только когда заказ не предзадан).
  useEffect(() => {
    if (!open || presetId) return;
    let alive = true;
    setOrdersLoading(true);
    setOrdersError(null);
    fetchPayableOrdersForSelect()
      .then((items) => {
        if (alive) setOrders(items);
      })
      .catch((e: unknown) => {
        if (alive) setOrdersError((e as Error).message);
      })
      .finally(() => {
        if (alive) setOrdersLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, presetId]);

  // Esc — закрыть (не во время submit).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phase !== "submitting") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, phase, onClose]);

  const trimmedReason = reason.trim();
  const trimmedAmount = amount.trim();
  // Cap клиентской проверки = доступно к созданию (due − reserved) — зеркало
  // серверского due-guard; без финансового контекста — только формат.
  // Сервер (due-guard) остаётся authority в любом случае.
  const availableForValidation =
    direction === "EXPENSE"
      ? refundableAmount.toFixed(2)
      : availableToPay.toFixed(2);
  // Пустое поле допустимо: amount опционален сервер-side (платёж на весь
  // остаток); блокируем только НЕКОРРЕКТНОЕ непустое значение.
  const amountValid =
    Boolean(activeOrderId) &&
    !financialsLoading &&
    (trimmedAmount.length === 0 || isValidPaymentAmount(trimmedAmount, availableForValidation));
  const amountTouchedButInvalid = trimmedAmount.length > 0 && !isValidPaymentAmount(trimmedAmount, availableForValidation);
  const canSubmit =
    phase !== "submitting" &&
    phase !== "success" &&
    Boolean(activeOrderId) &&
    (direction === "INCOME" || Boolean(refundPaymentId)) &&
    trimmedReason.length > 0 &&
    trimmedReason.length <= 255 &&
    amountValid;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return; // double-click / двойной POST — guarded
    amountTouchedRef.current = true;
    setPhase("submitting");
    setErrorKey(null);
    setErrorMessage(null);
    try {
      if (direction === "EXPENSE") {
        await api.post("/finance/refunds", {
          paymentId: refundPaymentId,
          amount: trimmedAmount,
          reason: trimmedReason,
          ...(initialNote.trim() ? { initialNote: initialNote.trim() } : {}),
        });
        onCreated?.();
        setPhase("success");
        closeTimerRef.current = setTimeout(onClose, 900);
        return;
      }
      const input: CreatePaymentInput = {
        orderId: activeOrderId,
        amount: trimmedAmount,
        paymentMethod,
        reason: trimmedReason,
        ...(initialNote.trim() ? { initialNote: initialNote.trim() } : {}),
      };
      const sig = JSON.stringify(input);
      if (!idemRef.current || idemRef.current.sig !== sig) {
        idemRef.current = { sig, key: newPaymentIdempotencyKey() };
      }
      const payment = await createPayment(input, { idempotencyKey: idemRef.current.key });
      setPhase("success");
      onCreated?.(payment);
      closeTimerRef.current = setTimeout(onClose, 900);
    } catch (err) {
      if (direction === "EXPENSE") {
        setErrorMessage((err as Error).message || "Не удалось создать возврат");
        setPhase("idle");
        return;
      }
      const key = paymentCreateErrorKey(err);
      if (key) setErrorKey(key);
      else setErrorMessage((err as Error).message || t("payments.create.error.generic", locale));
      setPhase("idle");
    }
  }

  if (!open) return null;

  const submitting = phase === "submitting";
  const success = phase === "success";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("payments.create.title", locale)}
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-4 text-lg font-bold text-ink">{t("payments.create.title", locale)}</h2>

        <div className="mb-4 flex gap-1 rounded-lg bg-panel p-1 text-xs">
          <button
            type="button"
            onClick={() => setDirection("INCOME")}
            className={`flex-1 rounded-md px-3 py-2 font-semibold ${direction === "INCOME" ? "bg-emerald-100 text-emerald-800" : "text-ink/60"}`}
          >
            {locale === "az" ? "Mədaxil · müştəri ödənişi" : locale === "en" ? "Income · client payment" : "Приход · платёж клиента"}
          </button>
          <button
            type="button"
            onClick={() => setDirection("EXPENSE")}
            className={`flex-1 rounded-md px-3 py-2 font-semibold ${direction === "EXPENSE" ? "bg-rose-100 text-rose-700" : "text-ink/60"}`}
          >
            {locale === "az" ? "Məxaric · müştəriyə qaytarma" : locale === "en" ? "Expense · client refund" : "Расход · возврат клиенту"}
          </button>
        </div>

        {direction === "EXPENSE" && (
          <p className="mb-3 rounded-lg border border-rose-100 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            Возврат рассчитывается от общей суммы платежей клиента по заказу. Система сама распределяет его по доступному остатку.
          </p>
        )}

        {success ? (
          <div className="space-y-4">
            <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
              {t("payments.create.success", locale)}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-line bg-white px-4 py-2 text-sm font-medium text-ink/60 hover:bg-panel"
            >
              {t("payments.create.cancel", locale)}
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-4">
            {/* Заказ */}
            <div>
              <label className={labelCls} htmlFor="create-payment-order">
                {t("payments.create.order", locale)}
              </label>
              {presetOrder ? (
                // Фиксированный контекст (Order/Booking detail) — заменить нельзя.
                <input
                  id="create-payment-order"
                  data-testid="create-payment-order-fixed"
                  value={presetOrder.label}
                  readOnly
                  disabled
                  className={inputCls}
                />
              ) : (
                <select
                  id="create-payment-order"
                  data-testid="create-payment-order-select"
                  value={orderId}
                  onChange={(e) => setOrderId(e.target.value)}
                  disabled={ordersLoading || submitting}
                  className={inputCls}
                >
                  <option value="">{t("payments.create.select_order", locale)}</option>
                  {orders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.referenceNumber} · {fmtMoney(o.amount, o.currency, locale)}
                    </option>
                  ))}
                </select>
              )}
              {ordersLoading && <div className="mt-1 text-xs text-ink/60">{t("payments.create.loading_orders", locale)}</div>}
              {!presetOrder && !ordersLoading && !ordersError && orders.length === 0 && (
                <div className="mt-1 text-xs text-ink/60">{t("payments.create.no_orders", locale)}</div>
              )}
              {ordersError && <div className="mt-1 text-xs text-red-500">{ordersError}</div>}
            </div>

            {/* Финансовый контекст заказа — readonly (MULTI/PARTIAL §7) */}
            {activeOrderId && (
              <div data-testid="create-payment-financials" className="rounded-lg border border-line bg-panel px-3 py-2.5">
                {financialsLoading ? (
                  <div className="text-xs text-ink/60">{t("payments.create.financials_loading", locale)}</div>
                ) : financialsError ? (
                  <div className="text-xs text-red-500">{t("payments.create.financials_error", locale)}</div>
                ) : financials ? (
                  <>
                    <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                      <div>
                        <dt className="font-semibold uppercase tracking-wide text-ink/60">{t("payments.create.order_total", locale)}</dt>
                        <dd className="mt-0.5 text-sm text-ink" data-testid="create-payment-order-total">
                          {fmtMoney(financials.amount, financials.currency, locale)}
                        </dd>
                      </div>
                      <div>
                        <dt className="font-semibold uppercase tracking-wide text-ink/60">{t("payments.create.paid", locale)}</dt>
                        <dd className="mt-0.5 text-sm text-emerald-700" data-testid="create-payment-paid">
                          {fmtMoney(displayedPaid.toFixed(2), financials.currency, locale)}
                        </dd>
                      </div>
                      <div>
                        <dt className="font-semibold uppercase tracking-wide text-ink/60">{t("payments.create.refunded", locale)}</dt>
                        <dd className="mt-0.5 text-sm text-rose-700" data-testid="create-payment-refunded">
                          {fmtMoney(displayedRefunded.toFixed(2), financials.currency, locale)}
                        </dd>
                      </div>
                      <div>
                        <dt className="font-semibold uppercase tracking-wide text-ink/60">{t("payments.create.due", locale)}</dt>
                        <dd className="mt-0.5 text-sm font-semibold text-amber-700" data-testid="create-payment-due">
                          {fmtMoney(displayedDue.toFixed(2), financials.currency, locale)}
                        </dd>
                      </div>
                    </dl>
                    {financials.reservedAmount != null && Number(financials.reservedAmount) > 0 ? (
                      <p
                        data-testid="create-payment-reserved-hint"
                        className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700"
                      >
                        {ti("payments.create.reserved_hint", locale, {
                          reserved: fmtMoney(financials.reservedAmount, financials.currency, locale),
                          available: fmtMoney(availableForValidation ?? "0", financials.currency, locale),
                        })}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            )}

            {/* Сумма платежа — EDITABLE (MULTI/PARTIAL): 0 < amount ≤ available
                (due − reserved), ≤2dp; default = доступно; сервер — authority. */}
            <div>
              <label className={labelCls} htmlFor="create-payment-amount">
                {t("payments.create.amount_label", locale)} *
              </label>
              <input
                id="create-payment-amount"
                data-testid="create-payment-amount"
                value={amount}
                onChange={(e) => {
                  amountTouchedRef.current = true;
                  setAmount(e.target.value);
                }}
                disabled={submitting || financialsLoading}
                inputMode="decimal"
                autoComplete="off"
                maxLength={32}
                placeholder={availableForValidation ?? ""}
                className={inputCls}
              />
              <div className="mt-1 text-xs text-ink/60">{t("payments.create.amount_hint", locale)}</div>
              {amountTouchedButInvalid && !financialsLoading && (
                <div role="alert" data-testid="create-payment-amount-error" className="mt-1 text-xs text-red-500">
                  {t("payments.create.error.amount", locale)}
                </div>
              )}
            </div>

            {/* Способ оплаты — allowlist AC-7 */}
            <div>
              <label className={labelCls} htmlFor="create-payment-method">
                {t("payments.create.method", locale)}
              </label>
              <select
                id="create-payment-method"
                data-testid="create-payment-method"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                disabled={submitting}
                className={inputCls}
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`payments.create.method.${m}`, locale)}
                  </option>
                ))}
              </select>
            </div>

            {/* Причина — обязательна */}
            <div>
              <label className={labelCls} htmlFor="create-payment-reason">
                {t("payments.create.reason", locale)} *
              </label>
              <input
                id="create-payment-reason"
                data-testid="create-payment-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={submitting}
                maxLength={255}
                className={inputCls}
              />
              <div className="mt-1 text-xs text-ink/60">{t("payments.create.reason_hint", locale)}</div>
            </div>

            {/* Примечание — опционально */}
            <div>
              <label className={labelCls} htmlFor="create-payment-note">
                {t("payments.create.note", locale)}
              </label>
              <textarea
                id="create-payment-note"
                data-testid="create-payment-note"
                value={initialNote}
                onChange={(e) => setInitialNote(e.target.value)}
                disabled={submitting}
                rows={2}
                maxLength={5000}
                className={inputCls}
              />
            </div>

            {errorKey && (
              <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {t(errorKey, locale)}
              </div>
            )}
            {errorMessage && (
              <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {errorMessage}
              </div>
            )}

            <div className="flex items-center gap-3 pt-1">
              <button
                type="submit"
                data-testid="create-payment-submit"
                disabled={!canSubmit}
                className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? "…" : t("payments.create.submit", locale)}
              </button>
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="rounded-lg border border-line bg-white px-4 py-2 text-sm font-medium text-ink/60 hover:bg-panel disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t("payments.create.cancel", locale)}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
