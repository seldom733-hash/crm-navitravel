/**
 * Navitravel CRM — narrated screen-recording toolkit.
 *
 * A video is a list of scenes. Each scene has narration text and an optional
 * browser action. The recorder:
 *   1. synthesises the narration with RHVoice (offline, cached by text hash);
 *   2. records the browser with Playwright while the action runs, holding the
 *      scene for at least the length of its narration;
 *   3. places every narration clip at its exact start time, burns subtitles
 *      in and produces an H.264 MP4.
 *
 * Requirements: Playwright + Chromium, ffmpeg/ffprobe, RHVoice-test with a
 * Russian voice (apt install rhvoice rhvoice-russian).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");
const { AZ, N, reportMissing } = require("./i18n");
const azSpeak = require("./az-speak");

const VOICE = process.env.TTS_VOICE || "aleksandr-hq";
const RATE = process.env.TTS_RATE || "100";
const BASE_URL = process.env.CRM_URL || "http://localhost:3000";
const W = 1440;
const H = 900;

/** Words RHVoice reads badly: spoken form only, subtitles keep the original. */
const PRONOUNCE = [
  [/Navitravel/g, "Навитрэвел"],
  [/\bCRM\b/g, "си-ар-эм"],
  [/WhatsApp/g, "вотсап"],
  [/\bKPI\b/g, "кей-пи-ай"],
  [/\bAZN\b/g, "манат"],
  [/\bSLA\b/g, "эс-эл-эй"],
  [/\bXLSX\b/g, "эксель"],
  [/\bCSV\b/g, "си-эс-ви"],
  [/\bQR\b/g, "кью-ар"],
  [/\bGMV\b/g, "джи-эм-ви"],
  [/\bPDF\b/g, "пи-ди-эф"],
  [/\bID\b/g, "ай-ди"],
  [/\bAPI\b/g, "эй-пи-ай"],
  [/\bAZAL\b/g, "азал"],
  [/(\d+)\s*%/g, "$1 процентов"],
  [/—/g, ","],
  [/«|»/g, ""],
];

function spoken(text) {
  return PRONOUNCE.reduce((s, [re, to]) => s.replace(re, to), text);
}

function duration(file) {
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString();
  return parseFloat(out);
}

// AZ: Meta MMS voice through a Python venv (see lib/mms_tts.py), or, with
// AZ_VOICE=omni, a cloned voice through OmniVoice (lib/ov_tts.py, OV_PROMPT).
const MMS_PYTHON = process.env.MMS_PYTHON || "python3";
const OMNI = AZ && process.env.AZ_VOICE === "omni";
const MMS_SCRIPT = path.join(__dirname, OMNI ? "ov_tts.py" : "mms_tts.py");
const AZ_ENGINE = OMNI ? `omni|${process.env.OV_SPEED || "0.85"}|${path.basename(process.env.OV_PROMPT || "")}` : "mms-azj";

function tts(text, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const engine = AZ ? AZ_ENGINE : `${VOICE}|${RATE}`;
  const key = crypto.createHash("sha1").update(`${engine}|${text}`).digest("hex").slice(0, 16);
  const wav = path.join(cacheDir, `${key}.wav`);
  if (!fs.existsSync(wav)) {
    if (AZ) {
      execFileSync(MMS_PYTHON, OMNI ? [MMS_SCRIPT] : ["-I", MMS_SCRIPT], {
        input: JSON.stringify({ text: azSpeak.spoken(text), out: wav }) + "\n",
        env: { ...process.env, HF_HUB_DISABLE_XET: "1" },
        stdio: ["pipe", "ignore", "inherit"],
      });
    } else {
      execFileSync("RHVoice-test", ["-p", VOICE, "-r", RATE, "-o", wav], { input: spoken(text) });
    }
  }
  return { file: wav, dur: duration(wav) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Visible cursor + click ripple (Playwright does not render the OS cursor). */
const CURSOR_SCRIPT = `
(() => {
  if (window.__cursorInstalled) return; window.__cursorInstalled = true;
  const install = () => {
    const c = document.createElement('div');
    c.id = '__rec_cursor';
    c.style.cssText = 'position:fixed;z-index:2147483647;left:0;top:0;width:22px;height:22px;pointer-events:none;transform:translate(-3px,-2px);transition:transform .05s;';
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l15 9-6.5 1.6L9 19z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
    const pos = (window.__recPos = window.__recPos || { x: -40, y: -40 });
    c.style.left = pos.x + 'px'; c.style.top = pos.y + 'px';
    document.addEventListener('mousemove', (e) => { pos.x = e.clientX; pos.y = e.clientY; c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    document.addEventListener('mousedown', (e) => {
      const r = document.createElement('div');
      r.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border-radius:50%;border:3px solid rgba(63,122,54,.9);background:rgba(63,122,54,.18);width:14px;height:14px;left:' + (e.clientX - 7) + 'px;top:' + (e.clientY - 7) + 'px;transition:all .45s ease-out;';
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => { r.style.width = '46px'; r.style.height = '46px'; r.style.left = (e.clientX - 23) + 'px'; r.style.top = (e.clientY - 23) + 'px'; r.style.opacity = '0'; });
      setTimeout(() => r.remove(), 600);
    }, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
})();
`;

class Recorder {
  constructor(name, opts = {}) {
    this.name = name;
    this.outDir = opts.outDir || path.resolve(__dirname, "..", "out", ...(AZ ? [OMNI ? "az-myvoice" : "az"] : []));
    this.workDir = path.join(this.outDir, ".work", name);
    this.cacheDir = path.resolve(this.outDir, ".tts-cache");
    this.clips = [];
    this.mouse = { x: W / 2, y: H / 2 };
  }

  async start() {
    fs.rmSync(this.workDir, { recursive: true, force: true });
    fs.mkdirSync(this.workDir, { recursive: true });
    this.browser = await chromium.launch({ args: [AZ ? "--lang=az-AZ" : "--lang=ru-RU"] });
    this.context = await this.browser.newContext({
      viewport: { width: W, height: H },
      locale: AZ ? "az-AZ" : "ru-RU",
      timezoneId: "Asia/Baku",
      recordVideo: { dir: this.workDir, size: { width: W, height: H } },
    });
    await this.context.addInitScript((lang) => {
      try {
        localStorage.setItem("travelhub.locale", lang);
      } catch {
        /* ignore */
      }
    }, AZ ? "az" : "ru");
    await this.context.addInitScript(CURSOR_SCRIPT);
    this.page = await this.context.newPage();
    this.t0 = Date.now();
    await this.page.setContent("<html><body style='margin:0;background:#1d2a20'></body></html>");
    return this.page;
  }

  now() {
    return (Date.now() - this.t0) / 1000;
  }

  /**
   * Narrate `text` while running `action`. The scene lasts as long as the
   * longer of the two, plus a short breathing pause.
   */
  async say(text, action, { pause = 0.45, minHold = 0 } = {}) {
    text = N(text);
    const clip = tts(text, this.cacheDir);
    const start = this.now();
    this.clips.push({ start, ...clip, text });
    const actionDone = (async () => {
      if (action) await action(this.page);
    })();
    await Promise.all([actionDone, sleep((Math.max(clip.dur, minHold) + pause) * 1000)]);
  }

  /** Silent pause / silent action (no narration). */
  async hold(seconds, action) {
    const t = Date.now();
    if (action) await action(this.page);
    const left = seconds * 1000 - (Date.now() - t);
    if (left > 0) await sleep(left);
  }

  // ── Interaction helpers ──────────────────────────────────────────────────

  async moveTo(x, y, steps = 22) {
    await this.page.mouse.move(x, y, { steps });
    this.mouse = { x, y };
  }

  async locate(target) {
    const loc = typeof target === "string" ? this.page.locator(target).first() : target;
    try {
      await loc.waitFor({ state: "visible", timeout: 30000 });
    } catch (e) {
      if (process.env.REC_FAIL_SHOT) await this.page.screenshot({ path: process.env.REC_FAIL_SHOT, fullPage: true }).catch(() => undefined);
      throw e;
    }
    await loc.scrollIntoViewIfNeeded().catch(() => undefined);
    const box = await loc.boundingBox();
    if (!box) throw new Error(`no box for ${target}`);
    return { loc, box };
  }

  async point(target) {
    const { box } = await this.locate(target);
    await this.moveTo(box.x + Math.min(box.width / 2, 120), box.y + box.height / 2);
  }

  async click(target, { wait = 350 } = {}) {
    const { box } = await this.locate(target);
    await this.moveTo(box.x + Math.min(box.width / 2, 120), box.y + box.height / 2);
    await sleep(160);
    await this.page.mouse.down();
    await sleep(60);
    await this.page.mouse.up();
    await sleep(wait);
  }

  /**
   * Click a left-menu item. Scrolls only the sidebar (never the document), so
   * the page keeps its layout, then waits for the new page to settle.
   */
  async nav(href, { settle = 900 } = {}) {
    await this.page.evaluate(() => window.scrollTo({ top: 0 }));
    await this.page.evaluate((h) => {
      const a = document.querySelector(`nav a[href="${h}"]`);
      if (!a) return;
      const aside = a.closest("aside");
      const r = a.getBoundingClientRect();
      if (aside && (r.bottom > window.innerHeight - 60 || r.top < 90)) aside.scrollTop += r.top - window.innerHeight / 2;
    }, href);
    await sleep(250);
    const loc = this.page.locator(`nav a[href="${href}"]`).first();
    await loc.waitFor({ state: "visible", timeout: 30000 });
    const box = await loc.boundingBox();
    await this.moveTo(box.x + Math.min(box.width / 2, 90), box.y + box.height / 2);
    await sleep(140);
    await this.page.mouse.down();
    await sleep(60);
    await this.page.mouse.up();
    await this.page.waitForURL((u) => u.pathname === href || u.pathname.startsWith(href + "/"), { timeout: 60000 }).catch(() => undefined);
    await this.page.waitForLoadState("networkidle").catch(() => undefined);
    await this.page.evaluate(() => window.scrollTo({ top: 0 }));
    await sleep(settle);
  }

  async type(target, text, { delay = 45 } = {}) {
    await this.click(target, { wait: 120 });
    await this.page.keyboard.type(text, { delay });
  }

  async select(target, value) {
    const { loc } = await this.locate(target);
    await this.point(loc);
    await loc.selectOption(value);
    await sleep(300);
  }

  async scrollBy(dy, steps = 12) {
    for (let i = 0; i < steps; i++) {
      await this.page.mouse.wheel(0, dy / steps);
      await sleep(40);
    }
  }

  async goto(pathname, { settle = 1200 } = {}) {
    await this.page.goto(BASE_URL + pathname, { waitUntil: "networkidle", timeout: 120000 }).catch(() => undefined);
    await sleep(settle);
  }

  async login(username, password) {
    await this.goto("/login", { settle: 600 });
    await this.type("#login", username, { delay: 60 });
    await this.type("#password", password, { delay: 40 });
    await this.click("button[type=submit]", { wait: 200 });
    await this.page.waitForURL(/\/app\//, { timeout: 120000 });
    await this.page.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(900);
  }

  async logout() {
    await this.context.clearCookies();
    await this.page.evaluate(() => {
      try {
        sessionStorage.clear();
      } catch {
        /* ignore */
      }
    });
  }

  /** Full-screen title card rendered in the browser (part intro / chapter). */
  async card(title, subtitle = "", kicker = "Navitravel CRM") {
    [title, subtitle, kicker] = [N(title), N(subtitle), N(kicker)];
    // Leave the app first: a live SPA page can re-render itself over setContent().
    await this.page.goto("about:blank").catch(() => undefined);
    await this.page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;height:100%;background:#1d2a20;font-family:Manrope,"DejaVu Sans",system-ui,sans-serif;color:#fff}
      .w{height:100%;display:flex;flex-direction:column;justify-content:center;padding:0 140px;position:relative;overflow:hidden}
      .w:before{content:"";position:absolute;inset:0;background-image:radial-gradient(circle at 1px 1px,rgba(255,255,255,.08) 1px,transparent 0);background-size:22px 22px}
      .g{position:absolute;right:-180px;bottom:-220px;width:620px;height:620px;border-radius:50%;background:#3f7a36;filter:blur(110px);opacity:.55}
      .k{position:relative;font-size:22px;letter-spacing:.14em;text-transform:uppercase;color:#9fd08f;font-weight:600}
      h1{position:relative;font-size:64px;line-height:1.08;margin:22px 0 0;font-weight:700;max-width:1050px}
      p{position:relative;font-size:26px;line-height:1.45;color:rgba(255,255,255,.75);max-width:980px;margin:26px 0 0}
    </style></head><body><div class="w"><div class="g"></div><div class="k">${kicker}</div><h1>${title}</h1>${subtitle ? `<p>${subtitle}</p>` : ""}</div></body></html>`);
  }

  /** Small on-screen label (chapter chip) shown over the app for the current scene. */
  async chip(text) {
    text = N(text);
    await this.page.evaluate((t) => {
      let el = document.getElementById("__rec_chip");
      if (!el) {
        el = document.createElement("div");
        el.id = "__rec_chip";
        el.style.cssText =
          "position:fixed;z-index:2147483645;right:24px;top:18px;padding:8px 14px;border-radius:999px;background:rgba(29,42,32,.92);color:#fff;font:600 14px Manrope,system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.18);pointer-events:none";
        document.documentElement.appendChild(el);
      }
      el.textContent = t;
      el.style.display = t ? "block" : "none";
    }, text);
  }

  /** Highlight a region (outline) to draw attention, removed on next navigation. */
  async highlight(target, ms = 2500) {
    const { box } = await this.locate(target);
    await this.page.evaluate(
      ({ b, ms: dur }) => {
        const el = document.createElement("div");
        el.style.cssText = `position:fixed;z-index:2147483644;pointer-events:none;left:${b.x - 6}px;top:${b.y - 6}px;width:${b.width + 12}px;height:${b.height + 12}px;border:3px solid #e0a020;border-radius:12px;box-shadow:0 0 0 9999px rgba(0,0,0,.12);transition:opacity .4s`;
        document.documentElement.appendChild(el);
        setTimeout(() => {
          el.style.opacity = "0";
          setTimeout(() => el.remove(), 450);
        }, dur);
      },
      { b: box, ms },
    );
  }

  // ── Assembly ─────────────────────────────────────────────────────────────

  async finish() {
    reportMissing();
    const video = this.page.video();
    await this.page.waitForTimeout(800);
    await this.context.close();
    await this.browser.close();
    const raw = await video.path();
    const total = duration(raw);

    // Subtitles (SRT): one cue per narration clip, split into ≤2 lines.
    const fmt = (s) => {
      const ms = Math.max(0, Math.round(s * 1000));
      const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
      const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
      const sec = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
      return `${h}:${m}:${sec},${String(ms % 1000).padStart(3, "0")}`;
    };
    const cues = [];
    for (const c of this.clips) {
      // long narration → several cues proportional to text length
      const sentences = c.text.match(/[^.!?]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [c.text];
      const chunks = [];
      for (const s of sentences) {
        if (chunks.length && (chunks[chunks.length - 1] + " " + s).length <= 110) chunks[chunks.length - 1] += " " + s;
        else chunks.push(s);
      }
      const totalLen = chunks.reduce((n, s) => n + s.length, 0);
      let t = c.start;
      for (const s of chunks) {
        const d = (c.dur * s.length) / totalLen;
        cues.push({ from: t, to: t + d, text: s });
        t += d;
      }
    }
    const srt = cues.map((q, i) => `${i + 1}\n${fmt(q.from)} --> ${fmt(q.to)}\n${q.text}\n`).join("\n");
    const srtFile = path.join(this.outDir, `${this.name}.srt`);
    fs.writeFileSync(srtFile, srt, "utf8");

    // Audio: place each clip at its start time.
    const inputs = [];
    const filters = [];
    this.clips.forEach((c, i) => {
      inputs.push("-i", c.file);
      const ms = Math.round(c.start * 1000);
      filters.push(`[${i + 1}:a]aresample=44100,adelay=${ms}|${ms}[a${i}]`);
    });
    const mix = `${this.clips.map((_, i) => `[a${i}]`).join("")}amix=inputs=${this.clips.length}:normalize=0:dropout_transition=0,apad[aout]`;
    const subStyle =
      "FontName=DejaVu Sans,FontSize=11,PrimaryColour=&H00FFFFFF,BackColour=&H96000000,BorderStyle=4,Outline=0,Shadow=0,MarginV=22,Alignment=2";
    const out = path.join(this.outDir, `${this.name}.mp4`);
    const vf = `subtitles=${srtFile.replace(/:/g, "\\:")}:force_style='${subStyle}'`;
    execFileSync(
      "ffmpeg",
      [
        "-y", "-hide_banner", "-loglevel", "error",
        "-i", raw, ...inputs,
        "-filter_complex", `${filters.join(";")};${mix};[0:v]${vf},format=yuv420p[vout]`,
        "-map", "[vout]", "-map", "[aout]",
        "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-r", "25",
        "-c:a", "aac", "-b:a", "160k",
        "-t", String(total),
        "-movflags", "+faststart",
        out,
      ],
      { stdio: "inherit" },
    );
    const script = this.clips.map((c) => `[${fmt(c.start).slice(0, 8)}] ${c.text}`).join("\n\n");
    fs.writeFileSync(path.join(this.outDir, `${this.name}.txt`), script, "utf8");
    return { out, seconds: total };
  }
}

module.exports = { Recorder, tts, sleep, BASE_URL };
