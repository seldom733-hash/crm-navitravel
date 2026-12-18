const { Client } = require("./lib");
(async () => {
  const c = new Client(); await c.login("admin", "admin123");
  const AZ = process.env.DEMO_LANG === "az";
  const hotels = AZ ? [
    ["Hotel Artemide","İtaliya","IT","Roma",4],["Hotel Quirinale","İtaliya","IT","Roma",4],
    ["Rixos Downtown Antalya","Türkiyə","TR","Antalya",5],["Swissotel The Bosphorus","Türkiyə","TR","İstanbul",5],
    ["Atlantis The Palm","BƏƏ","AE","Dubay",5],
  ] : [
    ["Hotel Artemide","Италия","IT","Рим",4],["Hotel Quirinale","Италия","IT","Рим",4],
    ["Rixos Downtown Antalya","Турция","TR","Анталья",5],["Swissotel The Bosphorus","Турция","TR","Стамбул",5],
    ["Atlantis The Palm","ОАЭ","AE","Дубай",5],
  ];
  for (const [name,countryName,countryCode,cityName,stars] of hotels) {
    const r = await c.post("/hotel-directory/hotels", { name, countryName, countryCode, cityName, stars }).catch(e => ({ err: e.message }));
    console.log(name, r.status ?? r.err ?? "ok");
  }
})();
