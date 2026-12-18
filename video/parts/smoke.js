const { Recorder } = require("../lib/recorder");
(async () => {
  const r = new Recorder("smoke");
  await r.start();
  await r.say("Navitravel CRM. Пробная запись.", () => r.card("Пробная запись", "Проверка звука, курсора и субтитров"));
  await r.say("Сотрудник вводит логин и пароль и попадает в рабочую область.", () => r.login("director", "Navi2026!"));
  await r.say("Это Центр принятия решений. Здесь собраны KPI и всё, что требует решения.", async () => { await r.goto("/app/command-center"); await r.point("text=Требует решения"); });
  console.log(await r.finish());
})().catch((e) => { console.error(e); process.exit(1); });
