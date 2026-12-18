/**
 * Azerbaijani text → the form the MMS voice can read.
 *
 * The MMS Azerbaijani model knows only lowercase Latin letters (with ə, ı,
 * ö, ü, ğ, ş, ç), so digits, abbreviations and brand names are spelled out
 * here. Subtitles keep the original text.
 */
"use strict";

const ONES = ["", "bir", "iki", "üç", "dörd", "beş", "altı", "yeddi", "səkkiz", "doqquz"];
const TENS = ["", "on", "iyirmi", "otuz", "qırx", "əlli", "altmış", "yetmiş", "səksən", "doxsan"];

function under1000(n) {
  const h = Math.floor(n / 100);
  const t = Math.floor((n % 100) / 10);
  const o = n % 10;
  const parts = [];
  if (h) parts.push(h === 1 ? "yüz" : `${ONES[h]} yüz`);
  if (t) parts.push(TENS[t]);
  if (o) parts.push(ONES[o]);
  return parts.join(" ");
}

/** 0 … 999 999 999 in words. */
function number(n) {
  n = Math.floor(Number(n));
  if (!Number.isFinite(n)) return "";
  if (n === 0) return "sıfır";
  const parts = [];
  const mln = Math.floor(n / 1e6);
  const th = Math.floor((n % 1e6) / 1000);
  const rest = n % 1000;
  if (mln) parts.push(`${under1000(mln)} milyon`);
  if (th) parts.push(th === 1 ? "min" : `${under1000(th)} min`);
  if (rest) parts.push(under1000(rest));
  return parts.join(" ");
}

/** Brand names and abbreviations, as an Azerbaijani speaker says them. */
const WORDS = [
  [/Navitravel/gi, "navitrevel"],
  [/\bCRM\b/g, "si ar em"],
  [/WhatsApp/gi, "vatsap"],
  [/\bKPI\b/g, "key pi ay"],
  [/\bAZN\b/g, "manat"],
  [/\bSLA\b/g, "es el ey"],
  [/\bXLSX\b/g, "eksel"],
  [/\bExcel\b/gi, "eksel"],
  [/\bCSV\b/g, "si es vi"],
  [/\bQR\b/g, "kyu ar"],
  [/\bGMV\b/g, "ci em vi"],
  [/\bPDF\b/g, "pi di ef"],
  [/\bID\b/g, "ay di"],
  [/\bAPI\b/g, "ey pi ay"],
  [/\bAZAL\b/g, "azal"],
  [/Coral Travel Baku/g, "koral trevel bakı"],
  [/Anex Tour/g, "aneks tur"],
  [/Hotel Artemide/g, "otel artemide"],
  [/Hotel Quirinale/g, "otel kvirinale"],
  [/Quirinale/g, "kvirinale"],
  [/Artemide/g, "artemide"],
  [/\bHotel\b/g, "otel"],
  [/\bTravel\b/g, "trevel"],
  [/\bTour\b/g, "tur"],
  [/\bonline\b/gi, "onlayn"],
  [/\bonlayn\b/gi, "onlayn"],
];

function lower(text) {
  // Azerbaijani casing: I → ı, İ → i
  return text.replace(/I/g, "ı").replace(/İ/g, "i").toLowerCase();
}

function spoken(text) {
  let s = text;
  for (const [re, to] of WORDS) s = s.replace(re, to);
  s = s
    .replace(/(\d+)\s*%/g, (_, n) => `${number(n)} faiz`)
    .replace(/(\d{1,2}):(\d{2})/g, (_, h, m) => `${number(h)} ${m === "00" ? "" : number(m)}`)
    .replace(/(\d+)[.,](\d+)/g, (_, a, b) => `${number(a)} tam ${number(b)}`)
    .replace(/\d+/g, (n) => number(n))
    .replace(/№/g, "nömrə")
    .replace(/[«»"“”„]/g, "")
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/→/g, ", ");
  return lower(s).replace(/\s+/g, " ").trim();
}

module.exports = { spoken, number };
