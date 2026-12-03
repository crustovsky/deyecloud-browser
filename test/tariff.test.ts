import { describe, expect, it } from "vitest";
import { dailyCost } from "../worker/cost";
import { daysInMonth, parseTariff, periodFor } from "../worker/tariff";

const G12 = parseTariff({
  currency: "PLN",
  periods: [
    { from: "2027-01-01", peak: 1.2, offpeak: 0.7, fixed_per_month: 31, export: 0.25 },
    { from: "2026-01-01", peak: 1.0, offpeak: 0.6, fixed_per_month: 30 },
  ],
})!;

const kwh = (day: string, peak = 0, offpeak = 0, exported = 0) => ({ day, import_peak_kwh: peak, import_offpeak_kwh: offpeak, export_kwh: exported });

describe("parseTariff", () => {
  it("is null when unset", () => {
    expect(parseTariff(undefined)).toBeNull();
    expect(parseTariff("")).toBeNull();
    expect(dailyCost(kwh("2026-06-01", 5, 5), null)).toBeNull();
  });
  it("reads JSON text, sorts periods and fills defaults", () => {
    const t = parseTariff('{"currency":"gbp","periods":[{"from":"2026-04-01","peak":0.3}]}')!;
    expect(t).toEqual({ currency: "GBP", periods: [{ from: "2026-04-01", peak: 0.3, offpeak: 0.3, fixed_per_month: 0, export: null }] });
    expect(G12.periods.map((p) => p.from)).toEqual(["2026-01-01", "2027-01-01"]);
  });
  it("rejects bad input", () => {
    expect(() => parseTariff({ currency: "zł", periods: [{ from: "2026-01-01", peak: 1 }] })).toThrow();
    expect(() => parseTariff({ currency: "PLN", periods: [] })).toThrow();
    expect(() => parseTariff({ currency: "PLN", periods: [{ from: "2026-01-01" }] })).toThrow();
    expect(() => parseTariff({ currency: "PLN", periods: [{ from: "1.1.2026", peak: 1 }] })).toThrow();
  });
});

describe("periodFor", () => {
  it("uses the last period starting on or before the day", () => {
    expect(periodFor(G12, "2025-12-31")).toBeNull();
    expect(periodFor(G12, "2026-01-01")?.peak).toBe(1.0);
    expect(periodFor(G12, "2026-12-31")?.peak).toBe(1.0);
    expect(periodFor(G12, "2027-01-01")?.peak).toBe(1.2);
  });
});

describe("dailyCost", () => {
  it("prices each zone and adds the day's share of the fixed charge", () => {
    const c = dailyCost(kwh("2026-06-10", 2, 10, 4), G12)!; // June has 30 days, export not valued
    expect(c).toEqual({ import_peak: 2, import_offpeak: 6, fixed: 1, export: 0, total: 9 });
  });
  it("credits export when it has a price", () => {
    const c = dailyCost(kwh("2027-01-10", 1, 0, 4), G12)!; // 31 days
    expect(c).toEqual({ import_peak: 1.2, import_offpeak: 0, fixed: 1, export: -1, total: 1.2 });
  });
  it("spreads the fixed charge over 28, 30 and 31 day months", () => {
    expect(daysInMonth("2026-02-10")).toBe(28);
    expect(daysInMonth("2028-02-10")).toBe(29);
    for (const [month, days] of [["02", 28], ["04", 30], ["10", 31]] as const) {
      // October includes the 25 hour day DST ends on: still one share per calendar day.
      let sum = 0;
      for (let d = 1; d <= days; d++) sum += dailyCost(kwh(`2026-${month}-${String(d).padStart(2, "0")}`), G12)!.fixed;
      expect(sum).toBeCloseTo(30, 2);
    }
  });
  it("a flat tariff needs only peak", () => {
    const flat = parseTariff({ currency: "EUR", periods: [{ from: "2026-01-01", peak: 0.4 }] });
    expect(dailyCost(kwh("2026-03-01", 10, 0), flat)!.total).toBe(4);
  });
  it("is null before the first period", () => {
    expect(dailyCost(kwh("2025-06-01", 5, 5), G12)).toBeNull();
  });
});
