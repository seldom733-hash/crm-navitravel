/** Minimal cookie-based client for the CRM API (demo / video scripts only). */
"use strict";
const BASE = process.env.CRM_API_URL || "http://127.0.0.1:4000/api/v1";

class Client {
  constructor() { this.cookie = ""; }
  async login(username, password) {
    const r = await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password }) });
    if (!r.ok) throw new Error(`login ${username}: ${r.status} ${await r.text()}`);
    this.cookie = (r.headers.getSetCookie() || []).map((c) => c.split(";")[0]).join("; ");
    return this;
  }
  async call(method, path, body, headers = {}) {
    const r = await fetch(`${BASE}${path}`, { method, headers: { "content-type": "application/json", cookie: this.cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text();
    let j = null;
    try { j = t ? JSON.parse(t) : null; } catch { j = t; }
    if (!r.ok) { const e = new Error(`${method} ${path} -> ${r.status}: ${typeof j === "object" ? JSON.stringify(j).slice(0, 400) : j}`); e.status = r.status; e.body = j; throw e; }
    return j;
  }
  get(p) { return this.call("GET", p); }
  post(p, b, h) { return this.call("POST", p, b ?? {}, h); }
  patch(p, b) { return this.call("PATCH", p, b ?? {}); }
}

module.exports = { Client, BASE };
