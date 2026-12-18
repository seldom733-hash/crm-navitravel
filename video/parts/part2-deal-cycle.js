/**
 * Часть 2. Полный цикл сделки: заявка → заказ → бронь → расчёты → закрытие.
 * Запуск: node video/parts/part2-deal-cycle.js
 *
 * Ожидает демо-данные из scripts/demo (сделка «Юсифов» — поездка завершена,
 * клиент оплатил 60%, поставщику не заплачено).
 */
"use strict";
const { Recorder, sleep } = require("../lib/recorder");
const { N, ui, uiAlt, uiStart, uiLabel } = require("../lib/i18n");

const PASS = process.env.DEMO_PASSWORD || "Navi2026!";
const SETTLE_CUSTOMER = N("Юсифов");

async function main() {
  const r = new Recorder("part2-deal-cycle");
  const page = await r.start();

  const field = (text, n = 0, tag = "input") =>
    page.locator("main label").filter({ hasText: new RegExp(`^\\s*${uiAlt(text)}`) }).nth(n).locator(tag).first();
  const fill = async (loc, value, { typed = false } = {}) => {
    await r.click(loc, { wait: 80 });
    if (typed) await page.keyboard.type(value, { delay: 35 });
    else await loc.fill(value);
    await sleep(120);
  };
  const button = (name, exact = true) => page.getByRole("button", { name: ui(name), exact });
  const act = async (name) => {
    await r.click(button(name).last(), { wait: 400 });
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(1600);
  };
  const switchUser = async (username, chip) => {
    await r.chip("");
    await r.logout();
    await r.login(username, PASS);
    await r.chip(chip);
  };
  const openDeal = async (seq) => {
    await r.goto(`/app/finance/deals/${seq}`, { settle: 1800 });
  };
  const panel = "#deal-close-panel";

  await r.card("Часть 2. Полный цикл сделки", "От создания заявки до её появления в реестре, бронирования, расчётов с клиентом и поставщиком и закрытия сделки.");
  await r.say("Часть вторая: полный цикл сделки. Создадим заявку, проведём её через заказ и бронирование, а затем покажем, когда и почему сделку можно закрыть.", null, { pause: 0.8 });

  // ── 1. Менеджер создаёт заявку ────────────────────────────────────────────
  await r.login("manager1", PASS);
  await r.chip("Менеджер · Нигяр Исмайлова");
  await r.say("Входим как менеджер по продажам Нигяр Исмайлова и открываем «Создание заявки».", async () => {
    await r.nav("/app/requests/create");
    await page.waitForLoadState("networkidle").catch(() => undefined);
  });

  await r.say("Клиент новый, поэтому выбираем «Новый» и заполняем фамилию, имя, телефон и email.", async () => {
    await r.click(button("Новый"), { wait: 200 });
    await fill(field("Фамилия"), N("Гасымов"), { typed: true });
    await fill(field("Имя"), N("Турал"), { typed: true });
    await fill(field("Телефон"), "+994 55 321 45 67", { typed: true });
    await fill(field("Email"), "tural.gasymov@mail.az");
  });

  await r.say("Покупатель сам едет в поездку, отмечаем «Клиент является туристом»: его имя сразу переносится в первого туриста. Заполняем дату рождения и паспорт.", async () => {
    await r.click(page.locator("main label").filter({ hasText: new RegExp(uiAlt("Клиент является туристом")) }).locator("input"), { wait: 300 });
    await fill(field("Дата рождения"), "14.03.1988");
    await fill(field("Гражданство"), "AZ");
    await fill(field("Серия документа"), "AA");
    await fill(field("Номер паспорта"), "4417825");
    await fill(field("Дата выдачи"), "10.05.2021");
    await fill(field("Срок действия"), "10.05.2031");
  });

  await r.say("Добавляем второго туриста, супругу клиента, с её паспортными данными. Без полных данных туристов заказ нельзя будет подтвердить.", async () => {
    await r.click(button("+ Добавить туриста"), { wait: 400 });
    await fill(field("Фамилия", 2), N("Гасымова"));
    await fill(field("Имя", 2), N("Лала"));
    await fill(field("Дата рождения", 1), "22.07.1990");
    await fill(field("Гражданство", 1), "AZ");
    await fill(field("Серия документа", 1), "AA");
    await fill(field("Номер паспорта", 1), "5530914");
    await fill(field("Дата выдачи", 1), "02.02.2022");
    await fill(field("Срок действия", 1), "02.02.2032");
  });

  await r.say("Теперь услуга: турпакет в Рим от туроператора Coral Travel Baku. Себестоимость 2900 манат, цена продажи 3450.", async () => {
    await r.select(field("Поставщик услуги", 0, "select"), { label: "Coral Travel Baku" });
    await fill(field("Себестоимость услуги"), "2900", { typed: true });
    await fill(field("Цена продажи"), "3450", { typed: true });
  });

  await r.say("Страна и город выбираются из справочника. Даты тура с 10 по 17 января, отель Artemide, стандартный номер на двоих, завтраки.", async () => {
    await fill(field("Страна"), uiLabel("Итал"), { typed: true });
    await sleep(500);
    await r.click(page.locator("main button", { hasText: new RegExp(`^${uiAlt("Италия")}$`) }).first(), { wait: 300 });
    await fill(field("Город"), uiLabel("Ри"), { typed: true });
    await sleep(500);
    await r.click(page.locator("main .absolute button", { hasText: new RegExp(`^${uiAlt("Рим")}`) }).first(), { wait: 300 });
    await fill(field("Начало тура"), "10.01.2027");
    await fill(field("Конец тура"), "17.01.2027");
    await fill(field("Название отеля"), "Hotel Artemide");
    await r.select(field("Тип номера", 0, "select"), { label: uiLabel("Стандарт") });
    await r.select(field("Тип размещения", 0, "select"), { label: uiLabel("DBL — двухместное") });
    await r.select(field("Тип питания", 0, "select"), { label: uiLabel("BB — завтраки") });
  });

  await r.say("Перелёт: из Баку в Рим и обратно, с временем вылета и прилёта. Сохраняем услугу.", async () => {
    const ap = page.locator("main select:has(option[value=GYD])");
    await r.select(ap.nth(0), "GYD");
    await r.select(ap.nth(1), "FCO");
    const tm = page.locator("main input[type=time]");
    await fill(tm.nth(0), "08:40");
    await fill(tm.nth(1), "11:55");
    await r.select(ap.nth(2), "FCO");
    await r.select(ap.nth(3), "GYD");
    await fill(tm.nth(2), "13:10");
    await fill(tm.nth(3), "19:45");
    await r.click(button("Сохранить услугу"), { wait: 700 });
  });

  await r.say("Внизу итог по пакету и сроки услуги, они подставились автоматически. Нажимаем «Создать заявку».", async () => {
    await r.highlight(page.locator("main").getByText(ui("Цены и сроки услуги")).locator("xpath=.."), 3000).catch(() => undefined);
    await r.click(button("Создать заявку"), { wait: 1500 });
  });

  const dealLink = page.getByRole("link", { name: uiStart("Открыть в Реестре продаж") });
  await dealLink.waitFor({ timeout: 60000 });
  const href = await dealLink.getAttribute("href");
  const seq = href.split("/").pop();

  await r.say("Заявка создана. Номер присваивается автоматически, и сделка сразу появляется в реестре.", async () => {
    await r.point(page.locator("main h1"));
  });

  await r.say("Открываем реестр сделок: новая сделка вверху списка, на стадии «Заявка», со статусом «Новая».", async () => {
    await r.nav("/app/finance/deals");
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(800);
    await r.highlight(page.locator("main table tbody tr").first(), 3500);
  });

  // ── 2. Заявка → заказ ─────────────────────────────────────────────────────
  await r.say("Открываем карточку. Сверху цепочка заявка, заказ, бронь. Слева клиент, параметры поездки и финансовый результат: ожидаемый доход 550 манат.", async () => {
    await r.click(page.locator(`main a[href="/app/finance/deals/${seq}"]`).first(), { wait: 300 });
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(1500);
  });

  await r.say("Менеджер проверил цену у поставщика и подтверждает её.", async () => {
    await act("Подтвердить цену");
  });
  await r.say("Клиент согласился с ценой, отмечаем «Клиент принял».", async () => {
    await act("Клиент принял");
  });
  await r.say("Конвертируем заявку в заказ. Теперь у сделки есть номер заказа, и можно принимать оплаты.", async () => {
    await act("Конвертировать в заказ");
  });
  await r.say("Принимаем заказ в работу и подтверждаем его. Данные обоих туристов заполнены, поэтому подтверждение доступно.", async () => {
    await act("Принять в работу");
    await act("Подтвердить заказ");
  });

  await r.say("Клиент вносит предоплату 30 процентов, 1035 манат картой. Менеджер регистрирует платёж.", async () => {
    await r.click(button("+ Добавить платёж").first(), { wait: 600 });
    await fill(page.locator("#create-payment-amount"), "1035");
    await r.select("#create-payment-method", { label: uiLabel("Банковская карта") });
    await fill(page.locator("#create-payment-reason"), N("Предоплата 30%"), { typed: true });
    await r.click(page.locator("[role=dialog], .fixed.inset-0").last().getByRole("button", { name: ui("Создать") }), { wait: 1500 });
  });
  await r.say("Платёж создан, но пока ожидает подтверждения финансистом. Деньги не считаются полученными, пока финансист их не подтвердит.", async () => {
    await r.point(page.getByText(ui("Оплата создана и ожидает подтверждения финансистом.")).first());
  });

  // ── 3. Финансист подтверждает оплату ──────────────────────────────────────
  await switchUser("finance", "Финансист · Севиндж Гасанова");
  await r.say("Входит финансист Севиндж Гасанова, открывает сделку и подтверждает поступление денег.", async () => {
    await openDeal(seq);
    await r.click(page.getByRole("button", { name: uiStart("Подтвердить оплату") }), { wait: 1800 });
  });
  await r.say("Предоплата учтена: получено 1035 манат, долг клиента 2415.", async () => {
    await r.highlight(page.getByText(ui("Финансовая сводка по сделке")).locator("xpath=../.."), 3500).catch(() => undefined);
  });

  // ── 4. Менеджер передаёт на бронирование ──────────────────────────────────
  await switchUser("manager1", "Менеджер · Нигяр Исмайлова");
  await r.say("Менеджер возвращается в сделку. Первая оплата получена, заказ можно отправить на бронирование.", async () => {
    await openDeal(seq);
    await act("Ожидаем оплату");
  });
  await r.say("Нажимаем «Отправить на бронь». Система создаёт бронь по услуге и передаёт её бронировщику.", async () => {
    await act("Отправить на бронь");
    await sleep(3000);
  });

  // ── 5. Бронировщик ────────────────────────────────────────────────────────
  await switchUser("operator", "Бронировщик · Лейла Керимова");
  await r.say("Бронировщик Лейла Керимова отправляет запрос поставщику и, получив ответ, подтверждает бронь.", async () => {
    await openDeal(seq);
    for (let i = 0; i < 6 && !(await button("Отправить на бронь").count()); i++) { await sleep(2000); await page.reload({ waitUntil: "networkidle" }); }
    await act("Отправить на бронь");
    await act("Подтвердить бронь");
  });
  await r.say("Бронь подтверждена. Справа блок «Закрытие сделки» с чек-листом. Закрыть сделку пока нельзя, и система показывает почему.", async () => {
    await r.locate(panel);
    await r.highlight(panel, 5000);
  });
  await r.say("Поездка ещё не состоялась: окончание услуги 17 января. Клиент должен ещё 2415 манат, поставщику не оплачено 2900. Кнопка «Закрыть сделку» неактивна.", async () => {
    await r.point(page.locator(panel).getByText(ui("Дата окончания услуги прошла")));
    await sleep(1500);
    await r.point(page.locator(panel).getByText(ui("Клиент рассчитался полностью")));
    await sleep(1500);
    await r.point(page.locator(panel).getByText(ui("Поставщику оплачено полностью")));
    await sleep(1200);
    await r.point(page.locator(panel).getByRole("button", { name: ui("Закрыть сделку") }));
  });

  // ── 6. Закрытие сделки после поездки ──────────────────────────────────────
  await r.chip("");
  await r.card("После поездки", "Сделка, где поездка уже закончилась: услуга оказана, но остались долги клиента и долг компании перед поставщиком.", "Закрытие сделки");
  await r.say("Чтобы не ждать января, возьмём сделку, где поездка уже закончилась. Тур в Боржоми, услуга оказана, но расчёты не завершены.", null, { pause: 0.6 });

  await switchUser("finance", "Финансист · Севиндж Гасанова");
  await r.say("Финансист находит сделку в реестре.", async () => {
    await r.nav("/app/finance/deals");
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(800);
    const row = page.locator("main table tbody tr", { hasText: SETTLE_CUSTOMER }).first();
    await r.highlight(row, 2500);
    await r.click(row.locator("a").first(), { wait: 300 });
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(1500);
  });
  await r.say("Бронь завершена, дата окончания услуги прошла: эти пункты отмечены зелёным. Но клиент не доплатил 880 манат, а поставщику не оплачено 1800. Пока долги есть, закрыть сделку нельзя.", async () => {
    await r.locate(panel);
    await r.highlight(panel, 6000);
  });

  await r.say("Клиент доплачивает остаток. Финансист вносит платёж на 880 манат банковским переводом.", async () => {
    await r.click(button("+ Добавить платёж").first(), { wait: 600 });
    await r.select("#create-payment-method", { label: uiLabel("Банковский перевод") });
    await fill(page.locator("#create-payment-reason"), N("Доплата после поездки"), { typed: true });
    await r.click(page.locator("[role=dialog], .fixed.inset-0").last().getByRole("button", { name: ui("Создать") }), { wait: 1500 });
  });
  await r.say("И подтверждает поступление. Пункт «Клиент рассчитался полностью» становится зелёным.", async () => {
    await r.click(page.getByRole("button", { name: uiStart("Подтвердить оплату") }), { wait: 1800 });
    await r.highlight(page.locator(panel), 2500);
  });

  await r.say("Теперь долг компании перед поставщиком. Оплачиваем туроператору Anex Tour 1800 манат.", async () => {
    await r.click(button("+ Добавить платёж").last(), { wait: 600 });
    await fill(page.locator("#supplier-payment-reason"), N("Оплата туроператору"), { typed: true });
    await r.click(page.locator("[role=dialog], .fixed.inset-0").last().getByRole("button", { name: ui("Создать") }), { wait: 1500 });
  });
  await r.say("Подтверждаем выплату. Все четыре условия выполнены, кнопка «Закрыть сделку» стала активной.", async () => {
    await r.click(button("Подтвердить").first(), { wait: 1800 });
    await r.locate(panel);
    await r.highlight(panel, 3500);
  });
  await r.say("Закрываем сделку.", async () => {
    await r.click(page.locator(panel).getByRole("button", { name: ui("Закрыть сделку") }), { wait: 2000 });
  });
  await r.say("Сделка закрыта: услуга оказана, клиент рассчитался полностью, компания рассчиталась с поставщиком.", async () => {
    await r.highlight(panel, 4000);
  });

  await r.say("В реестре сделка теперь со статусом «Закрыт»: долг клиента и остаток поставщику равны нулю.", async () => {
    await r.nav("/app/finance/deals");
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(800);
    await r.highlight(page.locator("main table tbody tr", { hasText: SETTLE_CUSTOMER }).first(), 4000);
  });

  await r.chip("");
  await r.card("Итог части 2", "Сделка закрывается только когда: бронь завершена, дата окончания услуги прошла, клиент оплатил полностью, компания оплатила поставщику. Эти же условия проверяет сервер.");
  await r.say("Итак, сделка закрывается только при четырёх условиях: бронь завершена, дата окончания услуги прошла, клиент полностью оплатил, а компания полностью рассчиталась с поставщиком. Эти же правила проверяет сервер, обойти их через интерфейс нельзя.", null, { pause: 1.2 });

  const res = await r.finish();
  console.log("done", res, "deal", seq);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
