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

describe('replaceNuclear without replaceImport', () => {
  // When replacing ONLY nuclear (not import), the backup should only cover
  // the actual power gap from nuclear removal, not additional sources.
  const BASE_REPLACE_NUCLEAR: SimulatorParams = {
    ...BASE,
    replaceImport: false,
    replaceNuclear: true,
  };

  it('realistic 2025 hour: nuclear removal creates correct gap', () => {
    // Real 2025 data: Demand 6204, Nuclear 1983, Coal 2106, Gas 303, Wind 367, Solar 1433, Hydro 63
    // Total without nuclear = 4272, so gap = 6204 - 4272 = 1932
    // With replaceImport=false, import is kept (but it's null in this real data, so computed as 0)
    const data = [
      makeHour('2025-02-06T09:00', 6204, {
        fossil_lignite: 2106,
        fossil_gas: 303,
        wind_onshore: 367,
        solar: 1433,
        hydro_reservoir: 63,
        nuclear: 1983,
      }),
    ];
    const params: SimulatorParams = {
      ...BASE_REPLACE_NUCLEAR,
      backupPowerMW: 5000, // unrestricted
    };
    const result = simulate(data, params);

    // Gap should be demand - otherGen = 6204 - 4272 = 1932 MW
    expect(result.hours[0]!.backupGen).toBeCloseTo(1932, -1);
    expect(result.stats.maxBackupGenMW).toBeLessThanOrEqual(2000);
  });

  it('backup covers gap from removed nuclear - simple case', () => {
    // Demand 3000, nuclear 1500, coal 1000, import 500 → gap 1500 when nuclear removed
    const data = [
      makeHour('2025-01-01T00:00', 3000, {
        fossil_lignite: 1000,
        nuclear: 1500,
        other: 500,
      }),
    ];
    const params: SimulatorParams = {
      ...BASE_REPLACE_NUCLEAR,
      backupPowerMW: 2000,
    };
    const result = simulate(data, params);
    expect(result.hours[0]!.backupGen).toBe(1500);
    expect(result.stats.totalUnmetMWh).toBe(0);
  });
});

describe('replaceImport=false', () => {
  // When replaceImport is NOT enabled, the historical import is fixed per hour.
  // Battery/hydro/backup can dispatch to reduce actual import usage, but the
  // simulation cannot use MORE import than was historically recorded.
  const BASE_NO_IMPORT: SimulatorParams = { ...BASE, replaceImport: false };

  it('historical import appears in generation.other', () => {
    // 1000 MW demand, 600 MW solar, 400 MW historical import → balanced
    const data = [makeHour('2025-01-01T00:00', 1000, { solar: 600, other: 400 })];
    const result = simulate(data, BASE_NO_IMPORT);
    expect(result.stats.totalUnmetMWh).toBe(0);
    expect(result.hours[0]!.generation.other).toBe(400);
  });

  it('historical import is capped — cannot use more than historically imported', () => {
    // Demand 1000, solar 200, historical import 400 → gap of 400 cannot be filled by extra import
    const data = [makeHour('2025-01-01T00:00', 1000, { solar: 200, other: 400 })];
    const result = simulate(data, BASE_NO_IMPORT);
    // Total supply = 200 + 400 = 600 < 1000 demand → 400 unmet
    expect(result.stats.totalUnmetMWh).toBe(400);
    expect(result.hours[0]!.generation.other).toBe(400); // import stays at historical level
  });

  it('battery discharges to reduce import need', () => {
    // Hour 0: 1000 MW demand, 200 MW solar, 400 MW import → 400 MW gap; battery fills it
    // Hour 1: 500 MW demand, 1000 MW solar → 500 MW surplus to charge battery
    const data = [
      makeHour('2025-01-01T00:00', 1000, { solar: 200, other: 400 }),
      makeHour('2025-01-01T01:00', 500, { solar: 1000, other: 0 }),
    ];
    const params: SimulatorParams = {
      ...BASE_NO_IMPORT,
      batteryPowerMW: 1000,
      batteryCapacityMWh: 1000, // starts full
    };
    const result = simulate(data, params);
    // Hour 0: battery (full) discharges 400 MW to fill gap → no unmet demand
    expect(result.stats.totalUnmetMWh).toBe(0);
    expect(result.hours[0]!.batteryDischarge).toBeCloseTo(400);
  });

  it('surplus from extra renewables charges battery, then battery reduces import', () => {
    // Hour 0: 500 MW demand, 2000 MW solar → 1500 MW surplus charges battery
    // Hour 1: 1000 MW demand, 100 MW solar, 0 import → 900 MW gap; battery covers it
    const data = [
      makeHour('2025-01-01T00:00', 500, { solar: 2000, other: 0 }),
      makeHour('2025-01-01T01:00', 1000, { solar: 100, other: 0 }),
    ];
    const params: SimulatorParams = {
      ...BASE_NO_IMPORT,
      batteryPowerMW: 1000,
      batteryCapacityMWh: 2000,
      batteryInitialSocPct: 0,
    };
    const result = simulate(data, params);
    expect(result.hours[0]!.batteryChargeIn).toBeGreaterThan(0);
    // Hour 1: battery covers the gap, no unmet demand
    expect(result.stats.totalUnmetMWh).toBe(0);
    expect(result.hours[1]!.batteryDischarge).toBeGreaterThan(0);
  });

  it('energy balance holds with historical import', () => {
    const data = [
      makeHour('2025-01-01T00:00', 1000, { solar: 400, other: 300 }),
      makeHour('2025-01-01T01:00', 800, { solar: 1200, other: 0 }),
      makeHour('2025-01-01T02:00', 1000, { solar: 200, other: 500 }),
    ];
    const params: SimulatorParams = {
      ...BASE_NO_IMPORT,
      batteryPowerMW: 500,
      batteryCapacityMWh: 1000,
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

/** Helper: generate N hours starting from a base timestamp */
function makeHours(
  specs: Array<{ demand: number; gen?: Partial<Record<GenerationKey, number>> }>,
): HourlyRecord[] {
  return specs.map((s, i) =>
    makeHour(`2025-01-01T${String(i).padStart(2, '0')}:00`, s.demand, s.gen ?? {}),
  );
}

describe('pre-charging', () => {
  it('hydro charges battery when backup is used ahead', () => {
    // Hours 0-1: small 100 MW gap (hydro can cover + spare hydro charges battery).
    // Hours 2-3: 1000 MW gap requiring backup.
    // Look-ahead from hour 0 sees backup usage → hydro-first, spare hydro charges battery.
    const data = makeHours([
      { demand: 1100, gen: { solar: 1000 } },  // hour 0: 100 MW gap
      { demand: 1100, gen: { solar: 1000 } },  // hour 1: 100 MW gap
      { demand: 2000, gen: { solar: 1000 } },  // hour 2: 1000 MW gap
      { demand: 2000, gen: { solar: 1000 } },  // hour 3: 1000 MW gap
    ]);
    const params: SimulatorParams = {
      ...BASE,
      hydroPowerMW: 500,
      hydroCapacityGWh: 1,       // 1000 MWh capacity
      hydroInitialSocPct: 50,    // 500 MWh initial
      batteryPowerMW: 500,
      batteryCapacityMWh: 2000,
      backupPowerMW: 2000,
    };
    const result = simulate(data, { ...params, batteryInitialSocPct: 0 } as SimulatorParams);

    // Hours 0-1: gap exists, look-ahead sees backup used at hours 2-3.
    // In the "backupUsed" path: hydro covers gap, spare hydro charges battery.
    const batteryChargedEarly = result.hours[0]!.batteryChargeIn + result.hours[1]!.batteryChargeIn;
    expect(batteryChargedEarly).toBeGreaterThan(0);
    // Hydro should be dispatched (covers 100 MW gap + charges battery)
    expect(result.hours[0]!.hydroDispatch).toBeGreaterThan(0);
  });

  it('battery preserved when unmet demand is ahead and hydro+backup can cover current gap', () => {
    // Hour 0: 500 MW gap (backup can cover).
    // Hours 1-2: balanced.
    // Hour 3: massive 10000 MW gap, backup (3000 MW) can't cover → unmet demand.
    const data = makeHours([
      { demand: 1500, gen: { solar: 1000 } },     // hour 0: 500 MW gap
      { demand: 1000, gen: { solar: 1000 } },     // hour 1: balanced
      { demand: 1000, gen: { solar: 1000 } },     // hour 2: balanced
      { demand: 10000, gen: { solar: 0 } },       // hour 3: 10000 MW gap → unmet
    ]);
    const params: SimulatorParams = {
      ...BASE,
      batteryPowerMW: 1000,
      batteryCapacityMWh: 5000,
      backupPowerMW: 3000,
    };
    const result = simulate(data, params);

    // Hour 0: look-ahead sees unmet demand at hour 3 → preserve battery.
    // Backup should cover the 500 MW gap, battery should NOT discharge.
    expect(result.hours[0]!.batteryDischarge).toBe(0);
    expect(result.hours[0]!.backupGen).toBeGreaterThanOrEqual(500);
  });

  it('battery discharged as last resort when hydro+backup cannot fully cover', () => {
    // Hour 0: 2000 MW gap. Hour 1: 8000 MW gap (unmet ahead).
    // Backup 1000 MW + battery 500 MW can't cover 2000, so 500 unmet.
    const data = makeHours([
      { demand: 2000, gen: { solar: 0 } },        // hour 0: 2000 MW gap
      { demand: 8000, gen: { solar: 0 } },        // hour 1: 8000 MW gap → unmet
    ]);
    const params: SimulatorParams = {
      ...BASE,
      batteryPowerMW: 500,
      batteryCapacityMWh: 2000,
      backupPowerMW: 1000,
    };
    const result = simulate(data, params);

    // Hour 0: unmet ahead → preserve battery. Backup covers 1000, gap remains 1000.
    // Battery as last resort: 500 MW (power-limited). Unmet: 500 MW.
    expect(result.hours[0]!.backupGen).toBeGreaterThanOrEqual(1000);
    expect(result.hours[0]!.batteryDischarge).toBe(500);
    expect(result.hours[0]!.unmetDemand).toBe(500);
  });

  it('backup charges battery at full power when unmet demand is ahead', () => {
    // Hour 0: 1000 MW gap. Hour 1: balanced. Hour 2: massive gap → unmet.
    // Backup has 5000 MW, only needs 1000 for gap → 4000 spare for charging
    // (limited by battery power 2000 MW).
    const data = makeHours([
      { demand: 2000, gen: { solar: 1000 } },     // hour 0: 1000 MW gap
      { demand: 1000, gen: { solar: 1000 } },     // hour 1: balanced
      { demand: 15000, gen: { solar: 0 } },       // hour 2: 15000 MW gap → unmet
    ]);
    const params: SimulatorParams = {
      ...BASE,
      batteryPowerMW: 2000,
      batteryCapacityMWh: 10000,
      backupPowerMW: 5000,
    };
    const result = simulate(data, { ...params, batteryInitialSocPct: 0 } as SimulatorParams);

    // Hour 0: backup covers 1000 gap + charges battery with spare capacity.
    // backupGen should be > 1000 (gap) because spare backup charges battery.
    expect(result.hours[0]!.backupGen).toBeGreaterThan(1000);
    expect(result.hours[0]!.batteryChargeIn).toBeGreaterThan(0);
  });

  it('backup pre-charges battery during surplus hours when gap is ahead', () => {
    // Hour 0: 500 MW surplus (gen > demand). Hour 1: balanced. Hour 2: massive gap → unmet.
    const data = makeHours([
      { demand: 500, gen: { solar: 1000 } },      // hour 0: 500 MW surplus
      { demand: 1000, gen: { solar: 1000 } },     // hour 1: balanced
      { demand: 15000, gen: { solar: 0 } },       // hour 2: 15000 MW gap → unmet
    ]);
    const params: SimulatorParams = {
      ...BASE,
      batteryPowerMW: 2000,
      batteryCapacityMWh: 10000,
      backupPowerMW: 3000,
    };
    const result = simulate(data, { ...params, batteryInitialSocPct: 0 } as SimulatorParams);

    // Hour 0 has surplus, but look-ahead sees unmet demand → backup starts to charge battery.
    expect(result.hours[0]!.backupGen).toBeGreaterThan(0);
    expect(result.hours[0]!.batteryChargeIn).toBeGreaterThan(0);
  });

  it('no pre-charging when no stress ahead', () => {
    // All hours: 200 MW gap, easily covered by battery (full) or backup.
    // No backup usage ahead, no unmet demand → normal dispatch.
    const data = makeHours([
      { demand: 1200, gen: { solar: 1000 } },     // hour 0: 200 MW gap
      { demand: 1200, gen: { solar: 1000 } },     // hour 1: 200 MW gap
      { demand: 1200, gen: { solar: 1000 } },     // hour 2: 200 MW gap
      { demand: 1200, gen: { solar: 1000 } },     // hour 3: 200 MW gap
    ]);
    const params: SimulatorParams = {
      ...BASE,
      batteryPowerMW: 1000,
      batteryCapacityMWh: 5000,
      backupPowerMW: 1000,
    };
    const result = simulate(data, params);

    // Normal dispatch: battery discharges to cover gap, no backup needed at all.
    expect(result.hours[0]!.batteryDischarge).toBeGreaterThan(0);
    expect(result.hours[0]!.backupGen).toBe(0);
  });
});
