/**
 * Demo WhatsApp messages for the "Ждут ответа в WhatsApp" block of the work
 * desk: two clients of manager1's deals, one client of manager2's deal and
 * one unknown number. Works only with the mock WhatsApp provider
 * (WHATSAPP_PROVIDER=mock): it calls POST /whatsapp/sessions/:id/demo-inbound.
 *
 * Run after reset.sh: node scripts/demo/whatsapp-desk.js
 * Not part of reset.sh, so the inbox stays empty for the part 3 video.
 */
"use strict";
const { Client } = require("./lib");

const AZ = process.env.DEMO_LANG === "az";
const L = (ru, az) => (AZ ? az : ru);

const MESSAGES = [
  ["+994502173710", L("Добрый день! Можно перенести трансфер на утро?", "Salam! Transferi səhərə keçirmək olar?")],
  ["+994557770018", L("Здравствуйте, сколько стоит экскурсия в Шеки на двоих?", "Salam, iki nəfər üçün Şəkiyə ekskursiya neçəyədir?")],
  ["+994502129484", L("Отправил паспорта всех троих, проверьте, пожалуйста", "Üç nəfərin pasportunu göndərdim, zəhmət olmasa yoxlayın")],
  ["+994502181081", L("Когда пришлёте ваучер на отель?", "Otel vauçerini nə vaxt göndərəcəksiniz?")],
];

async function main() {
  const admin = await new Client().login("admin", process.env.ADMIN_PASSWORD || "admin123");
  const { accounts } = await admin.get("/whatsapp/sessions");
  const session = accounts.find((a) => a.provider === "mock" && a.state === "CONNECTED");
  if (!session) throw new Error("No connected mock WhatsApp session: run reset.sh with WHATSAPP_PROVIDER=mock");
  for (const [phone, text] of MESSAGES) {
    await admin.post(`/whatsapp/sessions/${session.id}/demo-inbound`, { phone, text });
    console.log("inbound", phone);
    await new Promise((r) => setTimeout(r, 1200));
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
