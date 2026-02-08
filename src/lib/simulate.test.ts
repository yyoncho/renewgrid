import { describe, it, expect } from 'vitest';
import { simulate } from './simulate';
import { DEFAULT_PARAMS } from '../types/simulator';
import type { SimulatorParams } from '../types/simulator';
import type { HourlyRecord, GenerationKey } from '../types';
import { GENERATION_KEYS } from '../types';

/** Build a minimal HourlyRecord with all generation zeroed except overrides */
function makeHour(
  t: string,
  demand: number,
  gen: Partial<Record<GenerationKey, number>> = {},
): HourlyRecord {
  const rec: Record<string, number | string | null> = { t, demand };
  for (const key of GENERATION_KEYS) {
    rec[key] = gen[key] ?? 0;
  }
  return rec as unknown as HourlyRecord;
}

/** Params with everything disabled so tests are isolated */
const BASE: SimulatorParams = {
  ...DEFAULT_PARAMS,
  replaceCoal: false,
  replaceGas: false,
  replaceNuclear: false,
  replaceImport: true,
  windScale: 1,
  solarScale: 1,
  batteryPowerMW: 0,
  batteryCapacityMWh: 0,
  backupPowerMW: 0,
  hydroPowerMW: 0,
  hydroCapacityGWh: 0,
  hydroInitialSocPct: 0,
  hydroPumpPowerMW: 0,
  hydroPumpEfficiency: 0.8,
  simStartDate: null,
  simEndDate: null,
};

describe('simulate', () => {
  it('returns zero unmet demand when generation matches demand', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { solar: 1000 }),
      makeHour('2025-01-01T01:00', 800, { solar: 800 }),
    ];
    const result = simulate(data, BASE);
    expect(result.stats.totalUnmetMWh).toBe(0);
    expect(result.stats.hoursWithUnmet).toBe(0);
  });

  it('reports unmet demand when generation is below demand with no storage', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { solar: 400 }),
    ];
    const result = simulate(data, BASE);
    expect(result.stats.totalUnmetMWh).toBe(600);
    expect(result.stats.hoursWithUnmet).toBe(1);
    expect(result.stats.maxUnmetMW).toBe(600);
  });

  it('backup generator covers deficit up to its power limit', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { solar: 400 }),
    ];
    const params: SimulatorParams = { ...BASE, backupPowerMW: 500 };
    const result = simulate(data, params);
    expect(result.stats.totalBackupMWh).toBe(500);
    expect(result.stats.totalUnmetMWh).toBe(100);
  });

  it('backup generator fully covers deficit when power is sufficient', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { solar: 400 }),
      makeHour('2025-01-01T01:00', 1000, { solar: 600 }),
    ];
    const params: SimulatorParams = { ...BASE, backupPowerMW: 1000 };
    const result = simulate(data, params);
    expect(result.stats.totalUnmetMWh).toBe(0);
    expect(result.stats.totalBackupMWh).toBe(1000);
  });

  it('battery charges from excess and discharges into deficit', () => {
    const data = [
      // Hour 0: 500 MW deficit → battery discharges from full
      makeHour('2025-01-01T00:00', 1000, { solar: 500 }),
      // Hour 1: 500 MW excess → charges battery back
      makeHour('2025-01-01T01:00', 500, { solar: 1000 }),
    ];
    const params: SimulatorParams = {
      ...BASE,
      batteryPowerMW: 1000,
      batteryCapacityMWh: 1000,
    };
    const result = simulate(data, params);
    // Battery starts full at 1000 MWh
    // Hour 0: discharge 500, SOC → 500
    // Hour 1: charge 500 * 0.9 = 450, SOC → 950
    expect(result.stats.totalUnmetMWh).toBe(0);
    expect(result.hours[0]!.batteryDischarge).toBeCloseTo(500);
    expect(result.hours[1]!.batteryChargeIn).toBeCloseTo(500);
  });

  it('curtails excess when battery is full', () => {
    const data = [
      makeHour('2025-01-01T00:00', 500, { solar: 2000 }),
    ];
    const params: SimulatorParams = {
      ...BASE,
      batteryPowerMW: 500,
      batteryCapacityMWh: 200,
    };
    const result = simulate(data, params);
    // Battery starts full at 200 MWh — no room to charge
    // All 1500 MW excess is curtailed
    expect(result.stats.totalCurtailedMWh).toBeCloseTo(1500, 0);
  });

  it('hydro reservoir discharges to cover deficit', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { solar: 500 }),
    ];
    const params: SimulatorParams = {
      ...BASE,
      hydroPowerMW: 800,
      hydroCapacityGWh: 1,
      hydroInitialSocPct: 100,
    };
    const result = simulate(data, params);
    // Hydro covers 500 MW of the 500 gap (limited by gap, not by power)
    expect(result.hours[0]!.hydroDispatch).toBe(500);
    expect(result.stats.totalUnmetMWh).toBe(0);
  });

  it('replaces coal generation when replaceCoal is true', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { fossil_lignite: 500, solar: 500 }),
    ];
    const params: SimulatorParams = { ...BASE, replaceCoal: true };
    const result = simulate(data, params);
    expect(result.stats.totalUnmetMWh).toBe(500);
    expect(result.hours[0]!.generation.fossil_lignite).toBe(0);
  });

  it('scales wind generation by windScale', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { wind_onshore: 200 }),
    ];
    const params: SimulatorParams = { ...BASE, windScale: 5 };
    const result = simulate(data, params);
    expect(result.hours[0]!.generation.wind_onshore).toBe(1000);
    expect(result.stats.totalUnmetMWh).toBe(0);
  });

  it('scales solar generation by solarScale', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { solar: 100 }),
    ];
    const params: SimulatorParams = { ...BASE, solarScale: 10 };
    const result = simulate(data, params);
    expect(result.hours[0]!.generation.solar).toBe(1000);
    expect(result.stats.totalUnmetMWh).toBe(0);
  });

  it('date range filtering works', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { solar: 1000 }),
      makeHour('2025-01-02T00:00', 1000, { solar: 500 }),
      makeHour('2025-01-03T00:00', 1000, { solar: 1000 }),
    ];
    const params: SimulatorParams = {
      ...BASE,
      simStartDate: '2025-01-02',
      simEndDate: '2025-01-02',
    };
    const result = simulate(data, params);
    expect(result.hours).toHaveLength(1);
    expect(result.stats.totalUnmetMWh).toBe(500);
  });

  it('pumped hydro stores excess energy', () => {
    const data = [
      // Excess: charge pumped hydro
      makeHour('2025-01-01T00:00', 500, { solar: 1500 }),
      // Deficit: hydro dispatches
      makeHour('2025-01-01T01:00', 1000, { solar: 200 }),
    ];
    const params: SimulatorParams = {
      ...BASE,
      hydroPowerMW: 1000,
      hydroCapacityGWh: 1,
      hydroInitialSocPct: 0,
      hydroPumpPowerMW: 500,
      hydroPumpEfficiency: 0.8,
    };
    const result = simulate(data, params);
    // Pumped 500 MW input → stored 500 * 0.8 = 400 MWh
    expect(result.hours[0]!.hydroPumpedIn).toBe(500);
    // Gap is 800 MW but hydro only has 400 MWh stored
    expect(result.hours[1]!.hydroDispatch).toBe(400);
    expect(result.stats.totalUnmetMWh).toBe(400);
  });

  it('energy balance holds: generation + storage + backup = demand + curtailed + charging', () => {
    const data = Array.from({ length: 48 }, (_, i) =>
      makeHour(
        `2025-01-01T${String(i % 24).padStart(2, '0')}:00`,
        800 + 400 * Math.sin(i / 4),
        { solar: 500 * Math.max(0, Math.sin((i % 24 - 6) / 5)), wind_onshore: 200 + 100 * Math.sin(i / 6) },
      ),
    );
    const params: SimulatorParams = {
      ...BASE,
      batteryPowerMW: 500,
      batteryCapacityMWh: 2000,
      backupPowerMW: 500,
      hydroPowerMW: 300,
      hydroCapacityGWh: 0.5,
      hydroInitialSocPct: 50,
    };
    const result = simulate(data, params);
    for (const h of result.hours) {
      const totalGen = GENERATION_KEYS.reduce((s, k) => s + h.generation[k], 0);
      const supply = totalGen + h.batteryDischarge + h.hydroDispatch + h.backupGen;
      const consumption = h.demand + h.curtailed + h.batteryChargeIn + h.hydroPumpedIn;
      expect(supply + h.unmetDemand).toBeCloseTo(consumption, 5);
    }
  });
});
