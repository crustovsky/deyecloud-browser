// Cost of a day from its kWh totals and the tariff period covering it.
// Worked out when served and never stored, so editing TARIFF needs no rollup.

import type { Daily } from "./rollup";
import { daysInMonth, money, periodFor, type Tariff } from "./tariff";

export interface Cost {
  import_peak: number;
  import_offpeak: number;
  fixed: number; // the day's share of the monthly standing charges
  export: number; // negative: a credit
  total: number;
}

type Energy = Pick<Daily, "day" | "import_peak_kwh" | "import_offpeak_kwh" | "export_kwh">;

export function dailyCost(d: Energy, tariff: Tariff | null): Cost | null {
  const p = periodFor(tariff, d.day);
  if (!p) return null;
  const import_peak = d.import_peak_kwh * p.peak;
  const import_offpeak = d.import_offpeak_kwh * p.offpeak;
  const fixed = p.fixed_per_month / daysInMonth(d.day);
  const exported = p.export == null ? 0 : -d.export_kwh * p.export;
  return {
    import_peak: money(import_peak),
    import_offpeak: money(import_offpeak),
    fixed: money(fixed),
    export: money(exported),
    total: money(import_peak + import_offpeak + fixed + exported),
  };
}

export function withCost<T extends Energy>(d: T, tariff: Tariff | null): T & { cost: Cost | null } {
  return { ...d, cost: dailyCost(d, tariff) };
}
