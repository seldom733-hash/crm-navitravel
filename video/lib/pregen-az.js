/**
 * Pre-generates the AZ narration into the TTS cache in one Python process, so
 * recording never stalls on speech synthesis. Phrases with {n} (menu counts)
 * are generated for a range of numbers.
 *
 * Cloned voice: AZ_VOICE=omni OV_PROMPT=voice.pt [PREGEN_TXT=video/out/az] ... (lib/ov_tts.py).
 * Run: MMS_PYTHON=/path/to/venv/bin/python node video/lib/pregen-az.js
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const azSpeak = require("./az-speak");

const OMNI = process.env.AZ_VOICE === "omni";
const ENGINE = OMNI ? `omni|${process.env.OV_SPEED || "0.85"}|${path.basename(process.env.OV_PROMPT || "")}` : "mms-azj";
const OUT = path.resolve(__dirname, "..", "out", OMNI ? "az-myvoice" : "az", ".tts-cache");
const map = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "i18n", "az.json"), "utf8"));
fs.mkdirSync(OUT, { recursive: true });

const texts = new Set();
// PREGEN_TXT=<dir>: take the exact narration of finished videos (<part>.txt)
// instead of every az.json entry; much less work for a slow voice.
if (process.env.PREGEN_TXT) {
  for (const f of fs.readdirSync(process.env.PREGEN_TXT).filter((n) => n.endsWith(".txt")).sort()) {
    for (const block of fs.readFileSync(path.join(process.env.PREGEN_TXT, f), "utf8").split(/\n\n+/)) {
      const t = block.replace(/^\[\d\d:\d\d:\d\d\] /, "").trim();
      if (t) texts.add(t);
    }
  }
} else for (const v of Object.values(map)) {
  if (v.includes("{n}")) for (let n = 8; n <= 30; n++) texts.add(v.replace(/\{n\}/g, String(n)));
  else texts.add(v);
}
const jobs = [];
for (const t of texts) {
  const key = crypto.createHash("sha1").update(`${ENGINE}|${t}`).digest("hex").slice(0, 16);
  const out = path.join(OUT, `${key}.wav`);
  if (!fs.existsSync(out)) jobs.push(JSON.stringify({ text: azSpeak.spoken(t), out }));
}
console.log(`${texts.size} phrases, ${jobs.length} to generate`);
if (jobs.length) {
  const r = spawnSync(process.env.MMS_PYTHON || "python3", OMNI ? [path.join(__dirname, "ov_tts.py")] : ["-I", path.join(__dirname, "mms_tts.py")], {
    input: jobs.join("\n") + "\n",
    env: { ...process.env, HF_HUB_DISABLE_XET: "1" },
    stdio: ["pipe", "ignore", "inherit"],
    maxBuffer: 1 << 26,
  });
  process.exit(r.status ?? 1);
}
