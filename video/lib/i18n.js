/**
 * Language layer for the video scripts. VIDEO_LANG=az records the AZ version.
 *
 *  - N(text)  narration, cards, chips, chat messages and typed data: my AZ
 *             translation from video/i18n/az.json (key: the Russian text;
 *             digits in the key are written as {n} and filled back in order).
 *  - ui(text) a label of the CRM itself, for locators: the Azerbaijani label
 *             the app shows (video/i18n/ui-az.json, built from the frontend by
 *             build-ui-map.js). Returns a string, or a RegExp when the app has
 *             several translations.
 *  - uiAlt(text) regex source "(?:a|b)" for building own regexes.
 */
"use strict";
const fs = require("fs");
const path = require("path");

const LANG = (process.env.VIDEO_LANG || "ru").toLowerCase();
const AZ = LANG === "az";
const DIR = path.join(__dirname, "..", "i18n");
const load = (f) => (fs.existsSync(path.join(DIR, f)) ? JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")) : {});
const NARRATION = AZ ? load("az.json") : {};
const UI = AZ ? load("ui-az.json") : {};
const missing = new Set();

function N(text) {
  if (!AZ || text == null || !/[А-Яа-яЁё]/.test(text)) return text;
  if (NARRATION[text]) return NARRATION[text];
  const nums = text.match(/\d+(?:[.,]\d+)?/g) ?? [];
  const key = text.replace(/\d+(?:[.,]\d+)?/g, "{n}");
  if (NARRATION[key]) {
    let i = 0;
    return NARRATION[key].replace(/\{n\}/g, () => nums[i++] ?? "");
  }
  missing.add(text);
  return text;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function variants(text) {
  if (!AZ) return [text];
  if (UI[text]) return UI[text];
  const plus = /^\+\s*(.+)$/.exec(text);
  if (plus && UI[plus[1]]) return UI[plus[1]].map((v) => `+ ${v}`);
  return [text];
}

function ui(text) {
  const v = variants(text);
  return v.length === 1 ? v[0] : new RegExp(`^\\s*(?:${v.map(esc).join("|")})\\s*$`);
}

function uiAlt(text) {
  return `(?:${variants(text).map(esc).join("|")})`;
}

/** One label string (the first AZ variant), e.g. for selectOption({ label }). */
function uiLabel(text) {
  return variants(text)[0];
}

/** Regex for a label that starts with the given UI text. */
function uiStart(text) {
  return new RegExp(`^\\s*${uiAlt(text)}`);
}

function reportMissing() {
  if (missing.size) {
    const file = path.join(DIR, "az-missing.json");
    fs.writeFileSync(file, JSON.stringify([...missing], null, 1) + "\n");
    console.warn(`[i18n] ${missing.size} untranslated strings → ${file}`);
  }
}

module.exports = { LANG, AZ, N, ui, uiAlt, uiStart, uiLabel, reportMissing };
