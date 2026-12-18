/**
 * Часть 3. WhatsApp: переписка с клиентом, которая заканчивается заявкой.
 * Запуск: node video/parts/part3-whatsapp.js
 *
 * Требует mock-провайдер WhatsApp (WHATSAPP_PROVIDER=mock) и подключённый
 * демо-номер. Сообщения клиента имитируются через
 * POST /whatsapp/sessions/:id/demo-inbound (доступно только с mock-провайдером).
 */
"use strict";
const { Recorder, sleep } = require("../lib/recorder");
const { N, ui, uiAlt, uiStart, uiLabel } = require("../lib/i18n");
const { Client } = require("../lib/api");

const PASS = process.env.DEMO_PASSWORD || "Navi2026!";
const CLIENT_PHONE = "+994551234567";

async function main() {
  const admin = await new Client().login("admin", process.env.ADMIN_PASSWORD || "admin123");
  const { accounts } = await admin.get("/whatsapp/sessions");
  const sessionId = accounts[0].id;
  const clientSays = (text) => admin.post(`/whatsapp/sessions/${sessionId}/demo-inbound`, { phone: CLIENT_PHONE, text: N(text) });

  const r = new Recorder("part3-whatsapp");
  const page = await r.start();
  const button = (name, exact = true) => page.getByRole("button", { name: ui(name), exact });
  const field = (text, n = 0, tag = "input") =>
    page.locator("main label").filter({ hasText: new RegExp(`^\\s*${uiAlt(text)}`) }).nth(n).locator(tag).first();
  const fill = async (loc, value) => { await r.click(loc, { wait: 60 }); await loc.fill(value); await sleep(100); };
  const refresh = async () => { await r.click(button("Обновить"), { wait: 1500 }); };
  const managerSays = async (text) => {
    await r.type(page.locator("main textarea"), N(text), { delay: 18 });
    await r.click(button("Отправить"), { wait: 1500 });
  };

  await r.card("Часть 3. WhatsApp", "Переписка с клиентом прямо в CRM: система узнаёт клиента по номеру, а из диалога менеджер создаёт заявку.");
  await r.say("Часть третья: интеграция с WhatsApp. На примере переписки с клиентом покажем, как диалог превращается в заявку.", null, { pause: 0.8 });

  await r.login("manager1", PASS);
  await r.chip("Менеджер · Нигяр Исмайлова");
  await r.say("Рабочий номер компании подключён в разделе «Интеграции». Сообщения клиентов приходят во входящие WhatsApp, которые видит менеджер.", async () => {
    await r.nav("/app/settings/integrations/whatsapp");
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(1200);
  });

  await r.say("Открываем WhatsApp. Пока новых диалогов нет.", async () => {
    await r.nav("/app/whatsapp");
    await page.waitForLoadState("networkidle").catch(() => undefined);
  });

  await clientSays("Здравствуйте! Хотим с женой в Рим в конце января, дней на 7. Что можете предложить?");
  await r.say("Клиент пишет в WhatsApp компании. Сообщение сразу появляется в списке диалогов, и приходит оповещение.", async () => {
    await sleep(1500);
    await refresh();
    await r.highlight(page.locator("main button", { hasText: new RegExp(uiAlt("Клиент привязан")) }).first(), 3000);
  });

  await r.say("Отметка «Клиент привязан»: система нашла клиента по номеру телефона. Это Ильгар Новрузов, он уже ездил с нами. Открываем диалог: справа карточка клиента.", async () => {
    await r.click(page.locator("main button", { hasText: new RegExp(uiAlt("Клиент привязан")) }).first(), { wait: 1500 });
    await r.point(page.getByText(N("Ильгар Новрузов")).first());
  });

  await r.say("Менеджер отвечает прямо из CRM. Сообщение уходит клиенту в WhatsApp и сохраняется в истории.", async () => {
    await managerSays("Здравствуйте, Ильгар! Рады снова помочь. Подскажите даты и пожелания по отелю?");
  });

  await clientSays("Вылет 25 января, обратно 1 февраля. Нас двое. Отель 4 звезды в центре, с завтраками.");
  await r.say("Клиент уточняет даты и пожелания.", async () => {
    await sleep(1200);
    await refresh();
  });

  await r.say("Менеджер подбирает вариант и называет цену.", async () => {
    await managerSays("Предлагаю Hotel Quirinale 4*, 7 ночей, завтраки, перелёт Баку — Рим — Баку. Итого 3 980 AZN на двоих. Оформляем?");
  });

  await clientSays("Да, оформляйте! Паспорта: Новрузов Ильгар 05.09.1985, AA 3328190, до 14.06.2030. Новрузова Севиль 19.11.1988, AA 3328544, до 20.08.2031.");
  await r.say("Клиент согласен и присылает паспортные данные. Теперь можно оформлять заявку.", async () => {
    await sleep(1200);
    await refresh();
  });

  await r.say("Под карточкой клиента кнопка «Создать заявку». Она открывает форму, где клиент уже выбран.", async () => {
    await r.highlight(page.locator("a[href*=\"source=whatsapp\"]").first(), 2500);
    await r.click(page.locator("a[href*=\"source=whatsapp\"]").first(), { wait: 400 });
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(1500);
  });

  await r.say("Зелёная плашка показывает, что заявка пришла из диалога WhatsApp. Покупатель Ильгар Новрузов выбран автоматически.", async () => {
    await r.highlight(page.getByText(ui("Заявка из диалога WhatsApp — клиент уже выбран")).first(), 3000);
  });

  await r.say("Переносим данные из переписки: клиент едет сам, ставим отметку. Добавляем паспорт клиента и вторую туристку, супругу.", async () => {
    await r.click(page.locator("main label").filter({ hasText: new RegExp(uiAlt("Клиент является туристом")) }).locator("input"), { wait: 300 });
    await fill(field("Дата рождения"), "05.09.1985");
    await fill(field("Гражданство"), "AZ");
    await fill(field("Серия документа"), "AA");
    await fill(field("Номер паспорта"), "3328190");
    await fill(field("Срок действия"), "14.06.2030");
    await r.click(button("+ Добавить туриста"), { wait: 400 });
    const last = (await page.locator("main label").filter({ hasText: uiStart("Фамилия") }).count()) - 1;
    await fill(field("Фамилия", last), N("Новрузова"));
    await fill(field("Имя", last), N("Севиль"));
    await fill(field("Дата рождения", 1), "19.11.1988");
    await fill(field("Гражданство", 1), "AZ");
    await fill(field("Серия документа", 1), "AA");
    await fill(field("Номер паспорта", 1), "3328544");
    await fill(field("Срок действия", 1), "20.08.2031");
  });

  await r.say("Услуга из переписки: турпакет в Рим, Hotel Quirinale, с 25 января по 1 февраля, цена 3980 манат.", async () => {
    await r.select(field("Поставщик услуги", 0, "select"), { label: "Coral Travel Baku" });
    await fill(field("Себестоимость услуги"), "3350");
    await fill(field("Цена продажи"), "3980");
    await fill(field("Страна"), uiLabel("Итал"));
    await sleep(400);
    await r.click(page.locator("main button", { hasText: new RegExp(`^${uiAlt("Италия")}$`) }).first(), { wait: 300 });
    await fill(field("Город"), uiLabel("Ри"));
    await sleep(400);
    await r.click(page.locator("main .absolute button", { hasText: new RegExp(`^${uiAlt("Рим")}`) }).first(), { wait: 300 });
    await fill(field("Начало тура"), "25.01.2027");
    await fill(field("Конец тура"), "01.02.2027");
    await fill(field("Название отеля"), "Hotel Quirinale");
    await r.select(field("Тип номера", 0, "select"), { label: uiLabel("Стандарт") });
    await r.select(field("Тип размещения", 0, "select"), { label: uiLabel("DBL — двухместное") });
    await r.select(field("Тип питания", 0, "select"), { label: uiLabel("BB — завтраки") });
    await r.click(button("Сохранить услугу"), { wait: 700 });
  });

  await r.say("Создаём заявку.", async () => {
    await r.click(button("Создать заявку"), { wait: 1500 });
  });
  const dealLink = page.getByRole("link", { name: uiStart("Открыть в Реестре продаж") });
  await dealLink.waitFor({ timeout: 60000 });
  const seq = (await dealLink.getAttribute("href")).split("/").pop();

  await r.say("Заявка создана. Открываем её карточку.", async () => {
    await r.click(dealLink, { wait: 400 });
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(1800);
  });
  await r.say("В карточке канал сделки WhatsApp, менеджер Нигяр Исмайлова, клиент Ильгар Новрузов, два туриста с паспортами.", async () => {
    await r.highlight(page.getByText(ui("Источник / канал"), { exact: false }).first().locator("xpath=../.."), 3500).catch(() => undefined);
  });
  await r.say("А внизу блок «Общение с клиентом»: вся переписка из WhatsApp видна прямо в сделке.", async () => {
    const box = page.getByText(ui("Общение с клиентом"), { exact: false }).first();
    await r.locate(box);
    await r.highlight(box.locator("xpath=../.."), 3500).catch(() => undefined);
  });

  await r.say("Возвращаемся в диалог и сообщаем клиенту номер заявки.", async () => {
    await r.nav("/app/whatsapp");
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await r.click(page.locator("main button", { hasText: new RegExp(uiAlt("Клиент привязан")) }).first(), { wait: 1200 });
    await managerSays(`Ильгар, заявка № ${seq} оформлена. Счёт на предоплату пришлю сегодня.`);
  });

  await r.say("Сделка появилась в реестре и дальше идёт по обычному циклу из второй части: подтверждение цены, заказ, оплата, бронь и закрытие.", async () => {
    await r.nav("/app/finance/deals");
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(800);
    await r.highlight(page.locator("main table tbody tr").first(), 4000);
  });

  await r.chip("");
  await r.card("Итог части 3", "Клиент пишет в WhatsApp → CRM узнаёт его по номеру → менеджер ведёт диалог → «Создать заявку» → сделка в реестре с каналом WhatsApp и всей перепиской.");
  await r.say("Итак: клиент пишет в WhatsApp, CRM сама узнаёт его по номеру, менеджер ведёт диалог и в один клик создаёт заявку. Переписка остаётся привязанной к сделке.", null, { pause: 1.2 });

  const res = await r.finish();
  console.log("done", res, "deal", seq);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
