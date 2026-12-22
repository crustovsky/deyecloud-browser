#!/usr/bin/env node
// Serves the built site (dist/) with generated demo data instead of an
// inverter, for working on the pages and for the README screenshots. No
// Worker, no D1, nothing leaves the machine.
//
//   npm run demo                     http://localhost:8788
//   npm run demo -- --at 14:30       pretend it is 14:30 today
//
// A house with 6 kW of panels and a 10 kWh battery, about four months of it,
// always in the brighter half of the year so every page has something to show.

import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";

const PORT = Number(process.env.PORT ?? 8788);
const TZ = "Europe/Warsaw";
const OFFPEAK = [{ start: 22, end: 6 }, { start: 13, end: 15 }];
const PRICE = { currency: "EUR", peak: 0.31, offpeak: 0.18, fixed_per_month: 9, export: null };
const GAUGES = { pv: 6, grid: 12, load: 12 };
const DAYS = 120;
const STEP = 300;
const BATTERY_KWH = 10;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" };

const clock = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function local(ts) {
  const p = Object.fromEntries(clock.formatToParts(new Date(ts * 1000)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}
// Start of the local day a moment falls in, as unix seconds.
function dayStart(ts) {
  const p = local(ts);
  let t = ts - p.hour * 3600 - p.minute * 60 - (ts % 60);
  while (local(t).hour !== 0 || local(t).minute !== 0) t -= 1800; // a day with a clock change
  return t;
}
const startOf = (day) => dayStart(Date.parse(`${day}T12:00:00Z`) / 1000);
const offpeak = (ts) => OFFPEAK.some(({ start, end }) => { const h = local(ts).hour; return start < end ? h >= start && h < end : h >= start || h < end; });

const at = process.argv.indexOf("--at");
const fixed = at > 0 ? (() => { const [h, m] = String(process.argv[at + 1]).split(":").map(Number); return dayStart(Math.floor(Date.now() / 1000)) + h * 3600 + (m || 0) * 60; })() : null;
const now = () => fixed ?? Math.floor(Date.now() / 1000);

// The same numbers on every run.
let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

// One reading every five minutes: sun by the hour and the season, a house that
// wakes, cooks and sleeps, a battery that fills from the panels and in the
// cheap night hours, and the grid for whatever is left.
function simulate(until) {
  const rows = [];
  let soc = 55;
  let cloud = 0.6;
  let lastDay = "";
  let topUp = false;
  for (let ts = until - DAYS * 86400 - ((until - DAYS * 86400) % STEP); ts <= until; ts += STEP) {
    const { day, hour, minute } = local(ts);
    if (day !== lastDay) {
      cloud = 0.25 + rnd() * 0.75;
      lastDay = day;
    }
    const h = hour + minute / 60;
    const season = 0.62 + 0.2 * Math.sin((until - ts) / 86400 / 19); // 0 midwinter, 1 midsummer
    const half = 4 + 4 * season; // hours of sun either side of noon
    const sun = Math.max(0, Math.cos(((h - 12.3) / half) * (Math.PI / 2)));
    const pv = GAUGES.pv * (0.35 + 0.6 * season) * sun ** 1.4 * cloud * (0.9 + rnd() * 0.2);
    const base = 0.28 + 0.9 * (1 - season) * (0.7 + 0.3 * Math.cos(((h - 4) / 24) * 2 * Math.PI));
    const peak = (h > 6.5 && h < 8.5 ? 1.1 : 0) + (h > 17 && h < 21 ? 1.6 : 0) + (rnd() < 0.03 ? 2.2 : 0);
    const load = base + peak * (0.6 + rnd() * 0.5);
    // Battery: positive discharges. A top-up in the cheap night hours when it is nearly empty.
    let battery = 0;
    if (hour < 5 && soc < (topUp ? 45 : 20)) battery = -2.5;
    else if (pv > load && soc < 100) battery = -Math.min(3, pv - load);
    else if (pv < load && soc > 12 && !offpeak(ts)) battery = Math.min(3, load - pv);
    topUp = battery === -2.5;
    soc = Math.min(100, Math.max(10, soc - ((battery * STEP) / 3600 / BATTERY_KWH) * 100 * (battery < 0 ? 0.95 : 1)));
    const r = (v) => Math.round(v * 1000) / 1000;
    rows.push({ ts, pv_kw: r(pv), load_kw: r(load), grid_kw: r(load - pv - battery), battery_kw: r(battery), soc: Math.round(soc) });
  }
  // An outage, so the Day page has a gap to show.
  const hole = dayStart(until) - 86400 + 10 * 3600;
  return rows.filter((x) => x.ts < hole || x.ts >= hole + 50 * 60);
}

function rollup(day, rows) {
  const d = { day, pv_kwh: 0, load_kwh: 0, import_peak_kwh: 0, import_offpeak_kwh: 0, export_kwh: 0, batt_charge_kwh: 0, batt_discharge_kwh: 0, soc_min: null, soc_max: null, samples: rows.length };
  for (const x of rows) {
    const h = STEP / 3600;
    d.pv_kwh += x.pv_kw * h;
    d.load_kwh += x.load_kw * h;
    if (x.grid_kw < 0) d.export_kwh -= x.grid_kw * h;
    else d[offpeak(x.ts) ? "import_offpeak_kwh" : "import_peak_kwh"] += x.grid_kw * h;
    if (x.battery_kw > 0) d.batt_discharge_kwh += x.battery_kw * h;
    else d.batt_charge_kwh -= x.battery_kw * h;
    d.soc_min = d.soc_min == null ? x.soc : Math.min(d.soc_min, x.soc);
    d.soc_max = d.soc_max == null ? x.soc : Math.max(d.soc_max, x.soc);
  }
  const peak = d.import_peak_kwh * PRICE.peak;
  const off = d.import_offpeak_kwh * PRICE.offpeak;
  const [y, m] = day.split("-").map(Number);
  const fixedShare = PRICE.fixed_per_month / new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { ...d, cost: { import_peak: peak, import_offpeak: off, fixed: fixedShare, export: 0, total: peak + off + fixedShare } };
}

let cache = null;
function data() {
  const t = now();
  if (cache && t - cache.at < 60) return cache;
  const rows = simulate(t);
  const byDay = new Map();
  for (const x of rows) {
    const day = local(x.ts).day;
    byDay.set(day, [...(byDay.get(day) ?? []), x]);
  }
  return (cache = { at: t, rows, byDay, daily: new Map([...byDay].map(([day, list]) => [day, rollup(day, list)])) });
}

function api(path, q, method) {
  const t = now();
  const d = data();
  const today = local(t).day;
  if (path === "/api/config") return { title: "Energy", stationName: "Demo house", timezone: TZ, offpeak: OFFPEAK, gauges: GAUGES, tariff: PRICE };
  if (path === "/api/status") return { now: t, cursor: d.rows.at(-1).ts, lastRun: { at: t - 40, reason: "cron", caughtUp: true }, station: "Demo house", backoffUntil: null, apiCalls: { [today]: 212 } };
  if (path === "/api/latest") return { latest: d.rows.at(-1), today: d.daily.get(today) ?? null };
  if (path === "/api/day") {
    const day = q.get("date") ?? today;
    const start = startOf(day);
    const end = startOf(new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10));
    const rows = d.byDay.get(day) ?? [];
    const zones = [];
    for (let z = start; z < end; z += STEP) {
      const zone = offpeak(z) ? "offpeak" : "peak";
      const last = zones[zones.length - 1];
      if (last?.zone === zone) last.end = z + STEP;
      else zones.push({ start: z, end: z + STEP, zone });
    }
    const gaps = [];
    for (let i = 1; i < rows.length; i++) if (rows[i].ts - rows[i - 1].ts > 2 * STEP) gaps.push({ start: rows[i - 1].ts + STEP, end: rows[i].ts });
    return { day, start, end, rows, daily: d.daily.get(day) ?? null, zones, gaps };
  }
  if (path === "/api/daily") {
    const to = q.get("to") ?? today;
    const from = q.get("from") ?? local(t - 29 * 86400).day;
    const rows = [];
    for (let day = from; day <= to; day = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10)) {
      const row = d.daily.get(day);
      if (!row) continue;
      const elapsed = Math.min(86400, t - startOf(day));
      rows.push({ ...row, missing_min: Math.max(0, Math.round(elapsed / 60) - row.samples * 5) });
    }
    return { from, to, rows };
  }
  if (method === "POST" && path === "/api/ingest") return { reason: "manual", newest: d.rows.at(-1).ts, caughtUp: true };
  return null;
}

createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const send = (status, type, body) => res.writeHead(status, { "content-type": type, "cache-control": "no-store" }).end(body);
  if (url.pathname.startsWith("/api/")) {
    const out = api(url.pathname, url.searchParams, req.method);
    return send(out ? 200 : 404, "application/json; charset=utf-8", JSON.stringify(out ?? { error: "not found" }));
  }
  const p = normalize(url.pathname).replace(/\/+$/, "") || "/index";
  const file = [join("dist", p), join("dist", `${p}.html`)].find((f) => f.startsWith("dist") && existsSync(f) && extname(f));
  if (!file) return send(404, "text/html; charset=utf-8", readFileSync("dist/404.html"));
  // With --at the pages have to believe the pretended time too.
  const shim = `<script>{const D=Date,off=${fixed ?? 0}*1000-D.now();globalThis.Date=class extends D{constructor(...a){a.length?super(...a):super(D.now()+off)}static now(){return D.now()+off}}}</script>`;
  const body = readFileSync(file);
  send(200, TYPES[extname(file)] ?? "application/octet-stream", fixed && extname(file) === ".html" ? String(body).replace("<head>", `<head>${shim}`) : body);
}).listen(PORT, () => console.log(`demo data on http://localhost:${PORT}`));
