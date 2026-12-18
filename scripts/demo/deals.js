const { Client } = require("./lib");
const { Runner } = require("../../backend/test/scenarios/scenario-runner");

const day = (offset) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };

// DEMO_LANG=az: Latin-script names and Azerbaijani texts for the AZ video.
const AZ = process.env.DEMO_LANG === "az";
const L = (ru, az) => (AZ ? az : ru);

const PARTNERS = ["Anex Tour Azerbaijan", "Coral Travel Baku", "Hilton Baku", L("AZAL Авиалинии", "AZAL Hava Yolları"), "Caspian Transfer", "Qafqaz Resort Hotel"];

// stage: new | confirmed | order | ready | booked | inservice | closed | cancelled
const DEALS = [
  ["Эльвин", "Гасанов", "TOUR_PACKAGE", "Турция, Анталья — 7 ночей, всё включено", 3200, 2650, 2, "closed", -40, "manager1", 0],
  ["Лейла", "Алиева", "HOTEL", "Hilton Baku — 3 ночи, номер Deluxe", 1450, 1180, 2, "closed", -25, "manager2", 2],
  ["Рамиль", "Керимов", "FLIGHT", "Баку — Стамбул — Баку, AZAL", 860, 790, 1, "closed", -12, "manager1", 3],
  ["Айгюн", "Мамедова", "TOUR_PACKAGE", "ОАЭ, Дубай — 5 ночей, завтраки", 4100, 3500, 2, "inservice", -2, "saleshead", 1],
  ["Фарид", "Исмаилов", "TOUR_PACKAGE", "Египет, Шарм-эль-Шейх — 10 ночей", 3900, 3300, 3, "booked", 14, "manager1", 1, 0.4],
  ["Нармин", "Гусейнова", "HOTEL", "Qafqaz Resort, Габала — 4 ночи", 1260, 1020, 2, "booked", 9, "manager2", 5, 0.5],
  ["Тимур", "Аббасов", "TRANSFER", "Трансфер аэропорт — отель, минивэн", 120, 85, 4, "booked", 6, "manager2", 4, 1],
  ["Гюнай", "Сафарова", "TOUR_PACKAGE", "Грузия, Тбилиси — 4 дня, экскурсии", 1750, 1840, 2, "booked", 21, "manager1", 1, 0.3],
  ["Орхан", "Велиев", "CRUISE", "Круиз по Средиземному морю — 7 ночей", 5600, 4800, 2, "ready", 35, "saleshead", 1, 0.25],
  ["Сабина", "Рзаева", "HOTEL", "Отель в Шахдаге — 3 ночи, ски-пасс", 980, 940, 2, "ready", 18, "manager2", 5],
  ["Самир", "Наджафов", "FLIGHT", "Баку — Москва, бизнес-класс", 1240, 1100, 1, "order", 25, "manager1", 3],
  ["Ульвия", "Агаева", "TOUR_PACKAGE", "Турция, Бодрум — 7 ночей", 2980, 2500, 3, "order", 40, "manager2", 0],
  ["Эмиль", "Джафаров", "VISA", "Шенгенская виза — оформление", 180, 120, 1, "confirmed", 30, "manager1", null],
  ["Кенуль", "Бабаева", "TOUR_PACKAGE", "Мальдивы — 8 ночей, полупансион", 9800, 8400, 2, "confirmed", 60, "saleshead", 1],
  ["Ровшан", "Гулиев", "HOTEL", "Шеки Сарай — 2 ночи", 420, 330, 2, "new", 20, "manager2", 5],
  ["Динара", "Ахмедова", "TOUR_PACKAGE", "Таиланд, Пхукет — 10 ночей", 5200, 4400, 2, "new", 50, "manager1", 0],
  ["Вугар", "Османов", "INSURANCE", "Туристическая страховка, семья", 90, 55, 4, "new", 15, "manager1", null],
  ["Арзу", "Мусаева", "TOUR_PACKAGE", "Египет, Хургада — 7 ночей", 2400, 2050, 2, "cancelled", 10, "manager2", 1],
  // поездка уже закончилась, услуга оказана, но клиент доплатил не всё и поставщику не заплачено
  ["Камран", "Юсифов", "TOUR_PACKAGE", "Грузия, Боржоми — 5 ночей, полупансион", 2200, 1800, 2, "settle", -6, "manager1", 0, 0.6],
];

// same deals, Azerbaijani (Latin script)
const DEALS_AZ = [
  ["Elvin", "Həsənov", "Türkiyə, Antalya — 7 gecə, hər şey daxil"],
  ["Leyla", "Əliyeva", "Hilton Baku — 3 gecə, Deluxe otaq"],
  ["Ramil", "Kərimov", "Bakı — İstanbul — Bakı, AZAL"],
  ["Aygün", "Məmmədova", "BƏƏ, Dubay — 5 gecə, səhər yeməyi"],
  ["Fərid", "İsmayılov", "Misir, Şarm-əl-Şeyx — 10 gecə"],
  ["Nərmin", "Hüseynova", "Qafqaz Resort, Qəbələ — 4 gecə"],
  ["Teymur", "Abbasov", "Hava limanı — otel transferi, miniven"],
  ["Günay", "Səfərova", "Gürcüstan, Tbilisi — 4 gün, ekskursiyalar"],
  ["Orxan", "Vəliyev", "Aralıq dənizi kruizi — 7 gecə"],
  ["Səbinə", "Rzayeva", "Şahdağ oteli — 3 gecə, ski-pass"],
  ["Samir", "Nəcəfov", "Bakı — Moskva, biznes sinif"],
  ["Ülviyyə", "Ağayeva", "Türkiyə, Bodrum — 7 gecə"],
  ["Emil", "Cəfərov", "Şengen vizası — rəsmiləşdirmə"],
  ["Könül", "Babayeva", "Maldiv adaları — 8 gecə, yarımpansion"],
  ["Rövşən", "Quliyev", "Şəki Saray — 2 gecə"],
  ["Dinarə", "Əhmədova", "Tailand, Puket — 10 gecə"],
  ["Vüqar", "Osmanov", "Turist sığortası, ailə"],
  ["Arzu", "Musayeva", "Misir, Hurqada — 7 gecə"],
  ["Kamran", "Yusifov", "Gürcüstan, Borjomi — 5 gecə, yarımpansion"],
];
if (AZ) DEALS.forEach((d, i) => { [d[0], d[1], d[3]] = DEALS_AZ[i]; });

const COUNTRY = ["TR", "AZ", "TR", "AE", "EG", "AZ", "AZ", "GE", "IT", "AZ", "RU", "TR", "DE", "MV", "AZ", "TH", "AZ", "EG", "GE"];
const nightsOf = (title, type) => { const m = /(\d+)\s*(ноч|дн|gecə|gün)/.exec(title); return m ? Number(m[1]) : type === "FLIGHT" ? 4 : 3; };

const SURNAME_PATRONYM = AZ ? ["Əli", "Məmməd", "Həsən", "Rəşid", "Fuad", "İlqar"] : ["Али", "Мамед", "Гасан", "Рашид", "Фуад", "Ильгар"];

async function main() {
  const admin = await new Client().login("admin", "admin123");
  const users = (await admin.get("/users?pageSize=50")).items;
  const uid = (u) => users.find((x) => x.username === u)?.id;

  const partners = [];
  const existing = (await admin.get("/partners?pageSize=100")).items ?? [];
  for (const name of PARTNERS) {
    let p = existing.find((x) => x.name === name);
    if (!p) p = await admin.post("/partners", { name, countryCode: "AZ", status: "ACTIVE" });
    partners.push(p.partner ?? p);
  }
  console.log("partners", partners.length);

  for (let i = 0; i < DEALS.length; i++) {
    const [first, last, type, title, sale, cost, pax, stage, offset, manager, partnerIdx, payFrac] = DEALS[i];
    const partner = partnerIdx === null ? null : partners[partnerIdx];
    const runner = new Runner(admin, "demo");
    // partial client payment instead of the runner's full synthetic payment
    const frac = stage === "closed" || stage === "inservice" ? 1 : stage === "settle" ? payFrac : ["order", "ready"].includes(stage) ? (payFrac ?? 0) : payFrac ?? 1;
    runner.ensureSyntheticPayment = async (orderId) => {
      const order = await runner.order(orderId);
      if (["CANCELLED", "CLOSED", "FULFILLED"].includes(order.status)) return;
      const target = Math.round(Number(order.amount) * frac);
      const already = Number(order.paidAmount || 0);
      if (already >= target || target <= 0) return;
      const pay = await admin.post("/finance/payments", { orderId, amount: String(target - already), paymentMethod: i % 2 ? "CARD" : "CASH", reason: L("Оплата клиента", "Müştəri ödənişi") }, { "Idempotency-Key": `demo-pay-${orderId}-${Date.now()}` });
      await admin.post(`/finance/payments/${pay.code}/confirm`, {});
    };

    const phone = `+99450${String(2100000 + i * 7371).slice(0, 7)}`;
    const cust = await admin.post("/customers", { type: "PERSON", firstName: first, lastName: last, phone, email: `client${i + 1}@mail.az`, initialNote: L("Клиент из демо-набора", "Demo dəstindən müştəri") });
    const customer = cust.customer ?? cust;
    const travelers = Array.from({ length: pax }, (_, k) => ({ firstName: k === 0 ? first : `${SURNAME_PATRONYM[k % 6]}`, lastName: last, birthDate: `19${80 + ((i + k) % 19)}-0${1 + (k % 8)}-1${k % 9}`, position: k + 1 }));
    const body = {
      customerId: customer.id,
      requestType: type,
      displayedPrice: sale,
      displayedCurrency: "AZN",
      requestedServiceDate: day(offset),
      tripCountry: COUNTRY[i] ?? undefined,
      tripDetails: { dateFrom: day(offset), dateTo: day(offset + nightsOf(title, type)), country: COUNTRY[i] ?? undefined },
      travelerCount: pax,
      travelers,
      assignedManagerId: uid(manager),
      ...(partner ? { partnerId: partner.id } : {}),
      services: [{ serviceType: type, title, supplierName: partner?.name ?? null, data: { costPrice: String(cost), salePrice: String(sale) } }],
    };
    const req = await admin.post("/requests", body);
    const state = { customerId: customer.id, requestId: req.id, orderId: null, bookingId: null };

    const order = ["confirmPrice", "customerAccept", "convert", "process", "confirm", "waitFirstPayment", "send", "prepare", "service", "complete"];
    const stopAt = { new: null, confirmed: "confirmPrice", order: "process", ready: "confirm", booked: "booking.confirm", inservice: "service", closed: "complete", settle: "complete", cancelled: "cancel" }[stage];
    try {
      if (stage === "cancelled") {
        await admin.post(`/requests/${req.id}/confirm-price`, {});
        await admin.post(`/requests/${req.id}/customer-decline`, {});
      } else if (stopAt) {
        for (let s = 0; s < 24; s++) {
          const st = await runner.getState(state);
          const action = order.find((a) => st.actions.includes(a));
          if (!action) break;
          if (stage === "ready" && st.entity === "order" && action === "waitFirstPayment") break;
          await runner.performAction(state, action);
          const tag = st.entity === "booking" ? `booking.${action}` : action;
          if (tag === stopAt || action === stopAt) break;
        }
      }
      if (stage === "closed" && state.orderId) {
        // pay supplier obligations in full, then close
        const list = await admin.get(`/finance/obligations?orderId=${encodeURIComponent(state.orderId)}`);
        for (const item of (list?.items ?? []).filter((x) => Number(x.remainingAmount ?? 0) > 0)) {
          const p = await admin.post("/finance/supplier-payments", { orderId: state.orderId, partnerId: partner?.id ?? partners[0].id, amount: item.remainingAmount, currency: item.sourceCurrency ?? "AZN", method: "BANK_TRANSFER", comment: L("Оплата поставщику", "Təchizatçıya ödəniş"), allocations: [{ obligationCode: item.code, amount: item.remainingAmount, aznAmount: item.remainingAmount }] }, { "Idempotency-Key": `demo-spo-${item.code}-${Date.now()}` });
          await admin.post(`/finance/supplier-payments/${p.code}/confirm`, {}, { "Idempotency-Key": `demo-spoc-${p.code}-${Date.now()}` });
        }
        const o = await admin.get(`/orders/${state.orderId}`);
        if ((o.availableActions ?? []).includes("close")) await admin.patch(`/orders/${state.orderId}`, { action: "close", reason: L("Услуга оказана, расчёты завершены", "Xidmət göstərilib, hesablaşmalar tamamlanıb") });
      }
      const o = state.orderId ? await admin.get(`/orders/${state.orderId}`) : null;
      const r = await admin.get(`/requests/${req.id}`);
      console.log(`${i + 1}. ${last} ${stage}: request=${r.status} order=${o?.status ?? "-"} paid=${o?.paidAmount ?? "-"}/${o?.amount ?? "-"}`);
    } catch (e) {
      console.log(`${i + 1}. ${last} ${stage}: ERROR ${e.message.slice(0, 300)}`);
    }
  }

  // Часть 3: постоянный клиент, который напишет в WhatsApp (номер узнается автоматически)
  await admin.post("/customers", { type: "PERSON", firstName: L("Ильгар", "İlqar"), lastName: L("Новрузов", "Novruzov"), phone: "+994551234567", email: "ilgar.novruzov@mail.az", initialNote: L("Постоянный клиент, ездил в Турцию в 2025 году", "Daimi müştəri, 2025-ci ildə Türkiyəyə səyahət edib") });
  // демо-номер WhatsApp (mock-провайдер)
  const wa = await admin.post("/whatsapp/sessions", { label: L("Отдел продаж", "Satış şöbəsi") });
  await admin.post(`/whatsapp/sessions/${wa.account.id}/connect`, { confirm: true });
  console.log("whatsapp session", wa.account.id);
}
main().catch((e) => { console.error(e); process.exit(1); });
