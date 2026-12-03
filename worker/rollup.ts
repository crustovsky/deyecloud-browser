// Daily energy totals from 5 minute power samples. Pure, no I/O.

import type { Config } from "./config";
import { dayEnd, dayStart, localParts, zoneFor, type ZoneConfig } from "./time";

export interface Reading {
  ts: number;
  pv_kw: number | null;
  load_kw: number | null;
  grid_kw: number | null; // positive = import, negative = export
  battery_kw: number | null; // positive = discharging, negative = charging
  soc: number | null;
}

export interface Daily {
  day: string;
  pv_kwh: number;
  load_kwh: number;
  import_peak_kwh: number;
  import_offpeak_kwh: number;
  export_kwh: number;
  batt_charge_kwh: number;
  batt_discharge_kwh: number;
  soc_min: number | null;
  soc_max: number | null;
  samples: number;
}

// A sample represents power until the next sample. Gaps longer than this count
// as missing data rather than being stretched, so outages do not inflate totals.
export const MAX_GAP_S = 600;
const NOMINAL_GAP_S = 300;

export type RollupConfig = ZoneConfig & Pick<Config, "netting">;

// `rows` must be sorted by ts ascending and may include readings after the day
// ends; those only close the last interval of the day.
//
// With netting "hour", import and export are netted inside each clock hour, the
// way hourly net metering bills them: only the hour's balance counts, as import
// in that hour's zone or as export. A sample belongs to the hour it starts in.
export function rollupDay(day: string, rows: Reading[], cfg: RollupConfig): Daily {
  const start = dayStart(day, cfg.tz);
  const end = dayEnd(day, cfg.tz);
  const d: Daily = {
    day,
    pv_kwh: 0,
    load_kwh: 0,
    import_peak_kwh: 0,
    import_offpeak_kwh: 0,
    export_kwh: 0,
    batt_charge_kwh: 0,
    batt_discharge_kwh: 0,
    soc_min: null,
    soc_max: null,
    samples: 0,
  };
  // Start of the clock hour (unix seconds) -> signed grid kWh. Keyed by unix
  // time, so the hour that repeats when DST ends is two separate hours.
  const hours = new Map<number, number>();
  const addGrid = (ts: number, kwh: number) => {
    if (kwh <= 0) d.export_kwh += -kwh;
    else if (zoneFor(ts, cfg) === "peak") d.import_peak_kwh += kwh;
    else d.import_offpeak_kwh += kwh;
  };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.ts < start || r.ts >= end) continue;
    d.samples++;

    const next = rows[i + 1]?.ts ?? r.ts + NOMINAL_GAP_S;
    const h = Math.min(Math.max(next - r.ts, 0), MAX_GAP_S) / 3600;

    d.pv_kwh += (r.pv_kw ?? 0) * h;
    d.load_kwh += (r.load_kw ?? 0) * h;

    const grid = (r.grid_kw ?? 0) * h;
    if (cfg.netting === "hour") {
      const hour = r.ts - localParts(r.ts, cfg.tz).minute * 60 - (r.ts % 60);
      hours.set(hour, (hours.get(hour) ?? 0) + grid);
    } else {
      addGrid(r.ts, grid);
    }

    const batt = r.battery_kw ?? 0;
    if (batt > 0) d.batt_discharge_kwh += batt * h;
    else d.batt_charge_kwh += -batt * h;

    if (r.soc != null) {
      d.soc_min = d.soc_min == null ? r.soc : Math.min(d.soc_min, r.soc);
      d.soc_max = d.soc_max == null ? r.soc : Math.max(d.soc_max, r.soc);
    }
  }
  for (const [hour, kwh] of hours) addGrid(hour, kwh);
  return d;
}

export interface Gap {
  start: number;
  end: number;
}

// Stretches of [start, end) missing two or more consecutive frames: outages of the
// logger, the inverter or Deye's cloud. A single missed frame is left out on purpose:
// the logger's upload cycle runs a few seconds long, so about every three hours one
// upload slides into the next slot and leaves an empty one. Those still count in the
// daily missing minutes. `rows` must be sorted by ts ascending.
const GAP_MIN_S = MAX_GAP_S;

export function findGaps(rows: Reading[], start: number, end: number): Gap[] {
  const out: Gap[] = [];
  let prev = start - NOMINAL_GAP_S;
  for (const r of rows) {
    if (r.ts < start) continue;
    if (r.ts >= end) break;
    if (r.ts - prev > GAP_MIN_S) out.push({ start: prev + NOMINAL_GAP_S, end: r.ts });
    prev = r.ts;
  }
  if (end - prev > GAP_MIN_S) out.push({ start: prev + NOMINAL_GAP_S, end });
  return out;
}
