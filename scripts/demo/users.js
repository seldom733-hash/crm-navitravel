const { Client } = require("./lib");
const STAFF = [
  ["director", "Тофиг Алиев", "DIRECTOR"],
  ["finance", "Севиндж Гасанова", "FINANCE"],
  ["saleshead", "Рашад Мамедов", "SALES_HEAD"],
  ["manager1", "Нигяр Исмайлова", "SALES_MANAGER"],
  ["manager2", "Эльвин Гулиев", "SALES_MANAGER"],
  ["operator", "Лейла Керимова", "OPERATOR"],
];
(async () => {
  const a = await new Client().login("admin", "admin123");
  for (const [username, fullName, roleCode] of STAFF) {
    try { const u = await a.post("/users", { username, password: "Navi2026!", fullName, roleCode, email: `${username}@navitravel.demo` }); console.log("created", username, u.id ?? u.user?.id); }
    catch (e) { console.log("skip", username, e.message.slice(0, 120)); }
  }
})();
