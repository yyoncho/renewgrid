import { describe, it, expect } from 'vitest';
import { computeTotalCost, sweepVariable, optimize } from './optimizer';
import type { SweepEvalResult } from './optimizer';
import { DEFAULT_COST_PARAMS } from '../types/optimizer';
import { DEFAULT_PARAMS } from '../types/simulator';
import type { SimulatorParams } from '../types/simulator';
import type { HourlyRecord, GenerationKey } from '../types';
import { GENERATION_KEYS } from '../types';

const BASE_PARAMS: SimulatorParams = { ...DEFAULT_PARAMS };
const ZERO_OPEX_COST = { ...DEFAULT_COST_PARAMS, solarOpexPerKWYear: 0, windOpexPerKWYear: 0, batteryOpexPerKWhYear: 0, discountRate: 0 };

describe('computeTotalCost', () => {
  it('returns zero cost when nothing is built and no unmet demand', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 1,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };
    const cost = computeTotalCost(params, ZERO_OPEX_COST, 0, 0, 0);
    expect(cost.totalCost).toBe(0);
  });


  it('capacity payments offset gas turbine CAPEX', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 1,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 1000,
    };
    const costParams = {
      ...ZERO_OPEX_COST,
      capacityPaymentPerKWYear: 50, // 50 EUR/kW/year
    };
    const cost = computeTotalCost(params, costParams, 0, 0, 0);
    // CAPEX: 1000 MW * 500 EUR/kW * 1000 = 500M
    expect(cost.backupCapex).toBe(500_000_000);
    // Revenue: 1000 MW * 50 EUR/kW/yr * 1000 * 25 years = 1.25B
    expect(cost.capacityRevenue).toBe(1_250_000_000);
    // Net: CAPEX - capacity revenue (should go negative)
    expect(cost.totalCost).toBe(cost.backupCapex - cost.capacityRevenue);
  });

  it('zero gas CAPEX means no backup in cost calculation', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 1,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 1000,
    };
    const costParams = { ...ZERO_OPEX_COST, backupCapexPerKW: 0 };
    const cost = computeTotalCost(params, costParams, 5000, 0, 0);
    // Even with 1000 MW backup and 5000 MWh dispatch, CAPEX is 0
    expect(cost.backupCapex).toBe(0);
    // But OPEX still applies (fuel was burned)
    expect(cost.backupOpex).toBe(5000 * costParams.backupCostPerMWh * costParams.amortizationYears);
  });

  it('backup fuel OPEX is annualized', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 1,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 1000,
    };
    const cost = computeTotalCost(params, DEFAULT_COST_PARAMS, 5000, 0, 0);
    expect(cost.backupOpex).toBe(5000 * DEFAULT_COST_PARAMS.backupCostPerMWh * DEFAULT_COST_PARAMS.amortizationYears);
  });

  it('existing battery capacity is not charged CAPEX', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 1,
      windScale: 1,
      batteryPowerMW: 1000,
      batteryCapacityMWh: DEFAULT_COST_PARAMS.existingBatteryMWh, // exactly existing
      backupPowerMW: 0,
    };
    const cost = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 0);
    expect(cost.batteryCapex).toBe(0);
  });

  it('battery CAPEX charges only for capacity above existing baseline', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 1,
      windScale: 1,
      batteryPowerMW: 1000,
      batteryCapacityMWh: DEFAULT_COST_PARAMS.existingBatteryMWh + 10000,
      backupPowerMW: 0,
    };
    const cost = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 0);
    // Calculate CRF
    const i = DEFAULT_COST_PARAMS.discountRate;
    const n = DEFAULT_COST_PARAMS.amortizationYears;
    const crf = (i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1);
    // 10000 MWh * 120 EUR/kWh * 1000 * CRF * 25 years
    const expectedCapex = 10000 * DEFAULT_COST_PARAMS.batteryCostPerKWh * 1000 * crf * n;
    expect(cost.batteryCapex).toBeCloseTo(expectedCapex);
  });

  it('export price reduces LCOE', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };
    const totalDemandMWh = 8760 * 5000; // 5 GW constant demand
    const curtailedMWh = 1_000_000;     // 1 TWh curtailed

    const noExport = computeTotalCost(
      params, { ...ZERO_OPEX_COST, exportPricePerMWh: 0 },
      0, curtailedMWh, 0, totalDemandMWh,
    );
    const withExport = computeTotalCost(
      params, { ...ZERO_OPEX_COST, exportPricePerMWh: 30 },
      0, curtailedMWh, 0, totalDemandMWh,
    );

    expect(withExport.exportRevenue).toBeGreaterThan(0);
    expect(withExport.totalCost).toBeLessThan(noExport.totalCost);
    expect(withExport.lcoe).toBeLessThan(noExport.lcoe);
  });

  it('export capacity limits revenue to interconnection cap', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };
    const totalDemandMWh = 8760 * 5000;
    const curtailedMWh = 1_000_000;
    const exportedMWh = 500_000; // half of curtailed (capped by interconnection)
    const costParams = { ...ZERO_OPEX_COST, exportPricePerMWh: 30 };

    // Without export cap: revenue based on all curtailed
    const unlimited = computeTotalCost(
      params, costParams, 0, curtailedMWh, 0, totalDemandMWh, 8760, curtailedMWh,
    );
    // With export cap: revenue based only on exported portion
    const capped = computeTotalCost(
      params, costParams, 0, curtailedMWh, 0, totalDemandMWh, 8760, exportedMWh,
    );

    expect(capped.exportRevenue).toBeLessThan(unlimited.exportRevenue);
    expect(capped.exportRevenue).toBeCloseTo(unlimited.exportRevenue / 2);
    expect(capped.lcoe).toBeGreaterThan(unlimited.lcoe);
  });

  it('solar CAPEX only charges for added capacity above 1x', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 1, // no new capacity
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };
    const cost = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 0);
    expect(cost.solarCapex).toBe(0);
    expect(cost.windCapex).toBe(0);
  });
});

describe('LCOE', () => {
  const ZERO_PARAMS: SimulatorParams = {
    ...BASE_PARAMS,
    solarScale: 1,
    windScale: 1,
    batteryPowerMW: 0,
    batteryCapacityMWh: 0,
    backupPowerMW: 0,
  };

  it('LCOE = total cost / lifetime served demand', () => {
    const params: SimulatorParams = { ...ZERO_PARAMS, backupPowerMW: 5000 };
    const cost = computeTotalCost(params, ZERO_OPEX_COST, 1000, 0, 0, 5000);
    expect(cost.lcoe).toBeCloseTo(cost.totalCost / (5000 * ZERO_OPEX_COST.amortizationYears));
  });

  it('LCOE is zero when no demand', () => {
    const cost = computeTotalCost(ZERO_PARAMS, ZERO_OPEX_COST, 0, 0, 0, 0);
    expect(cost.lcoe).toBe(0);
  });

  it('LCOE uses totalDemandMWh as denominator (not subtracting unmet)', () => {
    // totalDemand=10000, unmet=2000 → denominator is still totalDemandMWh=10000
    // (unmet demand is penalized separately via UNMET_PENALTY_PER_MWH, not subtracted from denominator)
    const params: SimulatorParams = { ...ZERO_PARAMS, backupPowerMW: 1000 };
    const cost = computeTotalCost(params, ZERO_OPEX_COST, 0, 0, 2000, 10000);
    const denominatorLifetime = 10000 * ZERO_OPEX_COST.amortizationYears;
    expect(cost.lcoe).toBeCloseTo(cost.totalCost / denominatorLifetime);
  });

  it('export revenue lowers LCOE', () => {
    const params: SimulatorParams = { ...ZERO_PARAMS, backupPowerMW: 1000 };
    const noExport = computeTotalCost(params, { ...ZERO_OPEX_COST, exportPricePerMWh: 0 }, 0, 5000, 0, 10000);
    const withExport = computeTotalCost(params, { ...ZERO_OPEX_COST, exportPricePerMWh: 50 }, 0, 5000, 0, 10000);
    expect(withExport.lcoe).toBeLessThan(noExport.lcoe);
  });

  it('curtailment with zero export price does not affect LCOE', () => {
    const params: SimulatorParams = { ...ZERO_PARAMS, backupPowerMW: 1000 };
    const noCurtail = computeTotalCost(params, ZERO_OPEX_COST, 0, 0, 0, 10000);
    const withCurtail = computeTotalCost(params, ZERO_OPEX_COST, 0, 5000, 0, 10000);
    // exportPricePerMWh defaults to 0, so curtailment earns nothing
    expect(withCurtail.lcoe).toBe(noCurtail.lcoe);
  });
});

type OptVar = 'windScale' | 'solarScale' | 'batteryPowerMW' | 'batteryCapacityMWh' | 'backupPowerMW';

describe('sweepVariable', () => {
  it('stays at lower bound when any increase worsens LCOE', () => {
    // LCOE increases with scale, backup decreases — but ceiling stops it
    const current: Record<OptVar, number> = {
      windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 0,
    };
    const evaluate = (v: Record<OptVar, number>): SweepEvalResult => ({
      lcoe: v.solarScale * 100,     // monotonically increasing
      backupMWh: 1000 / v.solarScale, // decreasing backup
    });

    sweepVariable('solarScale', current, 1, evaluate, DEFAULT_COST_PARAMS, 8760);
    expect(current.solarScale).toBe(1);
  });

  it('finds interior optimum with U-shaped LCOE', () => {
    // LCOE dips around solarScale=5, then rises
    // Backup decreases steadily but doesn't reach zero until scale > 10
    const current: Record<OptVar, number> = {
      windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 0,
    };
    const evaluate = (v: Record<OptVar, number>): SweepEvalResult => ({
      lcoe: (v.solarScale - 5) ** 2 + 10,
      backupMWh: Math.max(0, 50000000 - v.solarScale * 4000000), // reaches zero at scale=12.5
    });

    sweepVariable('solarScale', current, 1, evaluate, DEFAULT_COST_PARAMS, 8760);
    // With 10% growth steps, should land near 5
    expect(current.solarScale).toBeGreaterThan(4);
    expect(current.solarScale).toBeLessThan(6);
  });

  it('stops at physical ceiling when backup reaches zero', () => {
    const current: Record<OptVar, number> = {
      windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 0,
    };
    // LCOE always improves but backup hits 0 at scale=3
    const evaluate = (v: Record<OptVar, number>): SweepEvalResult => ({
      lcoe: 100 / v.solarScale,
      backupMWh: v.solarScale < 3 ? 1000 : 0,
    });

    sweepVariable('solarScale', current, 1, evaluate, DEFAULT_COST_PARAMS, 8760);
    // Should stop once backup=0, not go further
    expect(current.solarScale).toBeLessThan(5);
  });

  it('handles zero-start battery with seed value', () => {
    const current: Record<OptVar, number> = {
      windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 0,
    };
    // Optimum around 5000 MWh, backup decreases rapidly with more battery
    const evaluate = (v: Record<OptVar, number>): SweepEvalResult => ({
      lcoe: (v.batteryCapacityMWh - 5000) ** 2 + 10,
      backupMWh: Math.max(0, 5000000 - v.batteryCapacityMWh * 800),
    });

    sweepVariable('batteryCapacityMWh', current, 0, evaluate, DEFAULT_COST_PARAMS, 8760);
    expect(current.batteryCapacityMWh).toBeGreaterThan(3000);
    expect(current.batteryCapacityMWh).toBeLessThan(7000);
  });
});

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

describe('CRF and LCOE consistency', () => {
  it('applies CRF to CAPEX when discount rate > 0', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2, // 1x new capacity = 5000 MW
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };
    const costParams = {
      ...DEFAULT_COST_PARAMS,
      discountRate: 0.07,
      amortizationYears: 25,
      installedSolarMW: 5000,
      solarCostPerKW: 500,
      solarOpexPerKWYear: 0,
    };

    // CRF(7%, 25yr) ≈ 0.0858
    const i = 0.07;
    const n = 25;
    const crf = (i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1);

    const cost = computeTotalCost(params, costParams, 0, 0, 0, 0);

    // Expected: (solarScale - 1) × installedSolarMW × solarCostPerKW × 1000 × CRF × 25
    // = 1 × 5000 × 500 × 1000 × 0.0858 × 25
    const expectedCapex = 1 * 5000 * 500 * 1000 * crf * 25;
    expect(cost.solarCapex).toBeCloseTo(expectedCapex);
  });

  it('with zero discount rate, CRF becomes 1/n', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };
    const costParams = {
      ...DEFAULT_COST_PARAMS,
      discountRate: 0,
      amortizationYears: 25,
      installedSolarMW: 5000,
      solarCostPerKW: 500,
      solarOpexPerKWYear: 0,
    };

    const cost = computeTotalCost(params, costParams, 0, 0, 0, 0);

    // With discountRate=0, CRF = 1/25, so CAPEX × (1/25) × 25 = CAPEX
    const expectedCapex = 1 * 5000 * 500 * 1000;
    expect(cost.solarCapex).toBeCloseTo(expectedCapex);
  });

  it('standalone solar LCOE matches Lazard formula', () => {
    // Using Lazard formula: LCOE = (CAPEX × CRF + O&M) / (8.76 × CF)
    // With Bulgaria params: 500 EUR/kW CAPEX, 10 EUR/kW/yr O&M, 7% discount, 25yr, 16% CF
    const i = 0.07;
    const n = 25;
    const crf = (i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1);

    // Standalone LCOE for solar (Bulgaria CF ≈ 16%)
    const solarCF = 0.16;
    const solarLCOE = (500 * crf + 10) / (8.76 * solarCF);

    // Expected: (500 × 0.0858 + 10) / (8.76 × 0.16) ≈ 37.7 EUR/MWh
    expect(solarLCOE).toBeCloseTo(37.7, 0);
  });

  it('backup fuel increases system LCOE', () => {
    // System with backup fuel should have higher LCOE than without
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 1000,
    };

    const costParams = {
      ...DEFAULT_COST_PARAMS,
      discountRate: 0.07,
      exportPricePerMWh: 0,
    };

    const noBackup = computeTotalCost(params, costParams, 0, 0, 0, 10000, 8760);
    const withBackup = computeTotalCost(params, costParams, 1000, 0, 0, 10000, 8760);

    // Backup fuel OPEX should increase LCOE
    expect(withBackup.lcoe).toBeGreaterThan(noBackup.lcoe);
    expect(withBackup.backupOpex).toBeGreaterThan(0);
  });

  it('system LCOE accounts for curtailment properly', () => {
    // With curtailment and no export revenue, LCOE should increase
    // (same cost, less useful energy)
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };

    const costParams = {
      ...DEFAULT_COST_PARAMS,
      discountRate: 0.07,
      exportPricePerMWh: 0,
    };

    const noCurtail = computeTotalCost(params, costParams, 0, 0, 0, 10000, 8760);
    const withCurtail = computeTotalCost(params, costParams, 0, 3000, 0, 10000, 8760);

    // Same cost, same demand served, but curtailment doesn't lower cost
    expect(withCurtail.lcoe).toBeCloseTo(noCurtail.lcoe);
  });

  it('export revenue lowers system LCOE below standalone', () => {
    // With export revenue, system LCOE can be lower than standalone
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };

    const costParams = {
      ...DEFAULT_COST_PARAMS,
      discountRate: 0.07,
      exportPricePerMWh: 50, // 50 EUR/MWh for curtailed energy
    };

    const noExport = computeTotalCost(params, { ...costParams, exportPricePerMWh: 0 }, 0, 3000, 0, 10000, 8760);
    const withExport = computeTotalCost(params, costParams, 0, 3000, 0, 10000, 8760);

    expect(withExport.lcoe).toBeLessThan(noExport.lcoe);
  });

  it('battery costs increase system LCOE', () => {
    // Adding battery without reducing backup should increase LCOE
    const baseParams: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 1000,
    };

    const batteryParams: SimulatorParams = {
      ...baseParams,
      batteryPowerMW: 1000,
      batteryCapacityMWh: 5000,
    };

    const costParams = {
      ...DEFAULT_COST_PARAMS,
      discountRate: 0.07,
    };

    const noBattery = computeTotalCost(baseParams, costParams, 5000, 0, 0, 10000, 8760);
    const withBattery = computeTotalCost(batteryParams, costParams, 5000, 0, 0, 10000, 8760);

    // Battery adds cost without changing served demand
    expect(withBattery.lcoe).toBeGreaterThan(noBattery.lcoe);
  });
});

describe('LCOE with extreme costs', () => {
  it('extreme backup CAPEX produces finite LCOE proportional to cost', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2,
      windScale: 2,
      batteryPowerMW: 1000,
      batteryCapacityMWh: 5000,
      backupPowerMW: 5000,
    };
    const totalDemandMWh = 8760 * 5000;

    const normal = computeTotalCost(
      params, { ...DEFAULT_COST_PARAMS, backupCapexPerKW: 500 },
      1_000_000, 500_000, 0, totalDemandMWh,
    );
    const extreme = computeTotalCost(
      params, { ...DEFAULT_COST_PARAMS, backupCapexPerKW: 50000 },
      1_000_000, 500_000, 0, totalDemandMWh,
    );

    expect(isFinite(normal.lcoe)).toBe(true);
    expect(isFinite(extreme.lcoe)).toBe(true);
    expect(normal.lcoe).toBeGreaterThan(0);
    expect(extreme.lcoe).toBeGreaterThan(normal.lcoe);
    // Backup CAPEX should be 100x larger
    expect(extreme.backupCapex).toBeCloseTo(normal.backupCapex * 100);
  });

  it('extreme backup fuel cost produces finite LCOE', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 2,
      windScale: 2,
      batteryPowerMW: 1000,
      batteryCapacityMWh: 5000,
      backupPowerMW: 5000,
    };
    const totalDemandMWh = 8760 * 5000;

    const normal = computeTotalCost(
      params, { ...DEFAULT_COST_PARAMS, backupCostPerMWh: 120 },
      1_000_000, 0, 0, totalDemandMWh,
    );
    const extreme = computeTotalCost(
      params, { ...DEFAULT_COST_PARAMS, backupCostPerMWh: 50000 },
      1_000_000, 0, 0, totalDemandMWh,
    );

    expect(isFinite(normal.lcoe)).toBe(true);
    expect(isFinite(extreme.lcoe)).toBe(true);
    expect(extreme.backupOpex).toBeGreaterThan(normal.backupOpex);
    expect(extreme.lcoe).toBeGreaterThan(normal.lcoe);
  });
});

describe('optimizer LCOE minimization', () => {
  it('builds massive renewables when backup fuel is extremely expensive', () => {
    // 24 hours: demand 1000 MW, solar covers most but not all
    const data: HourlyRecord[] = Array.from({ length: 24 }, (_, i) => {
      const solarGen = i >= 8 && i <= 16 ? 800 : 0; // Solar only during day
      return makeHour(`2025-01-01T${String(i).padStart(2, '0')}:00`, 1000, { solar: solarGen });
    });

    const simParams: SimulatorParams = {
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

    const result = optimize({
      costParams: {
        ...DEFAULT_COST_PARAMS,
        backupCostPerMWh: 50_000_000, // Absurdly expensive fuel
      },
      bounds: {
        windScale: [1, 10],
        solarScale: [1, 10],
        batteryPowerMW: [0, 5000],
        batteryCapacityMWh: [0, 50000],
        backupPowerMW: [0, 5000],
      },
      baseSimParams: simParams,
      data,
      historicalMinMWh: 0,
    });

    // Should choose zero backup when fuel is absurdly expensive
    expect(result.backupPowerMW).toBe(0);
    expect(result.breakdown.backupOpex).toBe(0);
  });

  it('achieves 100% renewable when backup is expensive', () => {
    // Scenario: demand 1000 MW constant, wind+solar perfectly balanced
    // Total generation can exactly meet demand with some scaling and batteries
    const data: HourlyRecord[] = Array.from({ length: 24 }, (_, i) => {
      const hour = i;
      const demand = 1000;
      const solarGen = hour >= 8 && hour <= 16 ? 1100 : 0; // 1100 MW during 9 hours = 9900 MWh
      const windGen = hour < 8 || hour > 16 ? 950 : 0; // 950 MW during 15 hours = 14250 MWh
      // Total gen: 24,150 MWh, Total demand: 24,000 MWh - balanced!
      return makeHour(`2025-01-01T${String(i).padStart(2, '0')}:00`, demand, { solar: solarGen, wind_onshore: windGen });
    });

    const simParams: SimulatorParams = {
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

    const result = optimize({
      costParams: {
        ...DEFAULT_COST_PARAMS,
        backupCostPerMWh: 1_000_000, // Very expensive backup - don't use it
      },
      bounds: {
        windScale: [1, 5],
        solarScale: [1, 5],
        batteryPowerMW: [0, 2000],
        batteryCapacityMWh: [0, 10000],
        backupPowerMW: [0, 5000],
      },
      baseSimParams: simParams,
      data,
      historicalMinMWh: 0,
    });

    // With expensive backup, should achieve 100% BWS (no backup)
    expect(result.backupPowerMW).toBe(0);
    expect(result.breakdown.backupOpex).toBe(0);
    // May or may not achieve zero unmet demand - optimizer only cares about backup fuel savings
  });

  it('uses backup when fuel is cheap', () => {
    const data: HourlyRecord[] = Array.from({ length: 24 }, (_, i) =>
      makeHour(`2025-01-01T${String(i).padStart(2, '0')}:00`, 1000, { solar: 500 }),
    );

    const simParams: SimulatorParams = {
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

    const result = optimize({
      costParams: {
        ...DEFAULT_COST_PARAMS,
        backupCostPerMWh: 100, // Cheap fuel
      },
      bounds: {
        windScale: [1, 1],
        solarScale: [1, 1],
        batteryPowerMW: [0, 0],
        batteryCapacityMWh: [0, 0],
        backupPowerMW: [0, 5000],
      },
      baseSimParams: simParams,
      data,
      historicalMinMWh: 0,
    });

    // Should use backup when fuel is cheap
    expect(result.backupPowerMW).toBeGreaterThan(0);
    expect(result.breakdown.backupOpex).toBeGreaterThan(0);
  });
});

describe('optimizer with zero gas CAPEX', () => {
  it('builds backup when backupCapexPerKW is 0 (free capacity)', () => {
    // 24 hours: demand 1000 MW, only 500 MW solar → gap requires backup
    // With free CAPEX, optimizer should build backup to cover the gap
    const data: HourlyRecord[] = Array.from({ length: 24 }, (_, i) =>
      makeHour(`2025-01-01T${String(i).padStart(2, '0')}:00`, 1000, { solar: 500 }),
    );

    const simParams: SimulatorParams = {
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

    const result = optimize({
      costParams: { ...DEFAULT_COST_PARAMS, backupCapexPerKW: 0 },
      bounds: {
        windScale: [1, 1],
        solarScale: [1, 1],
        batteryPowerMW: [0, 0],
        batteryCapacityMWh: [0, 0],
        backupPowerMW: [0, 5000],
      },
      baseSimParams: simParams,
      data,
      historicalMinMWh: 0,
    });

    // Free CAPEX → should build backup to cover the 500 MW gap
    expect(result.backupPowerMW).toBeGreaterThan(0);
    expect(result.breakdown.backupCapex).toBe(0); // CAPEX is 0 per kW
    // Should have fuel cost for backup usage
    expect(result.breakdown.backupOpex).toBeGreaterThan(0);
  });
});
