/**
 * Collects the CRM's own RU → AZ interface strings from the frontend sources,
 * so the AZ video scripts can find buttons and fields by their Azerbaijani
 * labels. Writes video/i18n/ui-az.json: { "<ru>": ["<az>", ...] }.
 *
 * Run: node video/lib/build-ui-map.js
 */
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const FE = path.join(ROOT, "frontend");
const map = new Map();
const add = (ru, az) => {
  if (!ru || !az || ru === az) return;
  if (!map.has(ru)) map.set(ru, new Set());
  map.get(ru).add(az);
};
const unq = (s) => {
  try {
    return JSON.parse(`"${s}"`);
  } catch {
    return s;
  }
};
const STR = String.raw`"((?:[^"\\\n]|\\.)*)"`;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.spec\./.test(e.name)) out.push(p);
  }
  return out;
}

for (const file of [...walk(path.join(FE, "app")), ...walk(path.join(FE, "components")), ...walk(path.join(FE, "lib"))]) {
  const src = fs.readFileSync(file, "utf8");
  // { ru: "...", az: "..." }
  for (const m of src.matchAll(new RegExp(String.raw`\bru:\s*${STR},\s*az:\s*${STR}`, "g"))) add(unq(m[1]), unq(m[2]));
  // tr("ru", "az", ...)
  for (const m of src.matchAll(new RegExp(String.raw`\btr\(\s*${STR},\s*${STR}`, "g"))) add(unq(m[1]), unq(m[2]));
  // ru → az maps in *-i18n.ts files: const AZ = { "ru": "az" }
  if (/-i18n\.ts$/.test(file)) {
    const start = src.search(/const AZ\b[^=]*=\s*\{/);
    if (start >= 0) {
      const end = src.indexOf("\n};", start);
      for (const m of src.slice(start, end).matchAll(new RegExp(String.raw`^\s*${STR}:\s*${STR}`, "gm"))) add(unq(m[1]), unq(m[2]));
    }
  }
}

// reference dictionaries from the demo seed ({"ru":..,"az":..} JSON)
const dicts = fs.readFileSync(path.join(ROOT, "scripts", "demo", "dicts.sql"), "utf8");
for (const m of dicts.matchAll(/\{"ru":"([^"]*)","az":"([^"]*)"/g)) add(m[1], m[2]);
// geography used in the videos
for (const [ru, az] of [["Италия", "İtaliya"], ["Рим", "Roma"], ["Итал", "İtal"], ["Ри", "Ro"]]) add(ru, az);

const out = Object.fromEntries([...map].sort().map(([k, v]) => [k, [...v]]));
fs.mkdirSync(path.join(__dirname, "..", "i18n"), { recursive: true });
fs.writeFileSync(path.join(__dirname, "..", "i18n", "ui-az.json"), JSON.stringify(out, null, 1) + "\n");
console.log(Object.keys(out).length, "strings");
