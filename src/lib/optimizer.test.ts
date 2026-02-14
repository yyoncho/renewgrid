import { describe, it, expect } from 'vitest';
import { computeTotalCost, sweepVariable, optimize } from './optimizer';
import type { SweepEvalResult } from './optimizer';
import { DEFAULT_COST_PARAMS } from '../types/optimizer';
import type { CostParams } from '../types/optimizer';
import { DEFAULT_PARAMS } from '../types/simulator';
import type { SimulatorParams } from '../types/simulator';
import type { HourlyRecord, GenerationKey } from '../types';
import { GENERATION_KEYS } from '../types';

const BASE_PARAMS: SimulatorParams = { ...DEFAULT_PARAMS };
const ZERO_OPEX_COST = { ...DEFAULT_COST_PARAMS, solarOpexPerKWYear: 0, windOpexPerKWYear: 0, batteryOpexPerKWhYear: 0 };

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

  it('includes VOLL penalty for unmet demand', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 1,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };
    const costParams = { ...ZERO_OPEX_COST, vollPerMWh: 10000 };
    const cost = computeTotalCost(params, costParams, 0, 0, 100);
    expect(cost.vollCost).toBe(100 * 10000 * costParams.amortizationYears);
    expect(cost.totalCost).toBe(cost.vollCost);
  });

  it('VOLL penalty makes unmet demand very expensive', () => {
    const params: SimulatorParams = {
      ...BASE_PARAMS,
      solarScale: 1,
      windScale: 1,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      backupPowerMW: 0,
    };
    const costParams = { ...DEFAULT_COST_PARAMS, vollPerMWh: 10000 };
    const withUnmet = computeTotalCost(params, costParams, 0, 0, 1000);
    // 1000 MWh * 10000 EUR/MWh * 25 years = 250M EUR
    expect(withUnmet.vollCost).toBe(250_000_000);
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
    // 10000 MWh * 120 EUR/kWh * 1000 = 1.2B
    expect(cost.batteryCapex).toBe(10000 * DEFAULT_COST_PARAMS.batteryCostPerKWh * 1000);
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

  it('LCOE uses served demand (total minus unmet)', () => {
    // totalDemand=10000, unmet=2000 → served=8000
    // LCOE = totalCost / (8000 * 25)
    const params: SimulatorParams = { ...ZERO_PARAMS, backupPowerMW: 1000 };
    const cost = computeTotalCost(params, ZERO_OPEX_COST, 0, 0, 2000, 10000);
    const servedLifetime = (10000 - 2000) * ZERO_OPEX_COST.amortizationYears;
    expect(cost.lcoe).toBeCloseTo(cost.totalCost / servedLifetime);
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

// Cost params for sweep tests — solar/wind cost triggers the economic ceiling
const SWEEP_COST_PARAMS: CostParams = {
  ...DEFAULT_COST_PARAMS,
  backupCostPerMWh: 100,
};

type OptVar = 'windScale' | 'solarScale' | 'batteryPowerMW' | 'batteryCapacityMWh';

describe('sweepVariable', () => {
  it('stays at lower bound when any increase worsens LCOE', () => {
    // LCOE increases with scale, backup decreases — but ceiling stops it
    const current: Record<OptVar, number> = {
      windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0,
    };
    const evaluate = (v: Record<OptVar, number>): SweepEvalResult => ({
      lcoe: v.solarScale * 100,     // monotonically increasing
      backupMWh: 1000 / v.solarScale, // decreasing backup
    });

    sweepVariable('solarScale', current, 1, evaluate, SWEEP_COST_PARAMS, 8760);
    expect(current.solarScale).toBe(1);
  });

  it('finds interior optimum with U-shaped LCOE', () => {
    // LCOE dips around solarScale=5, then rises
    // Backup stays high enough to justify continued search
    const current: Record<OptVar, number> = {
      windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0,
    };
    const evaluate = (v: Record<OptVar, number>): SweepEvalResult => ({
      lcoe: (v.solarScale - 5) ** 2 + 10,
      backupMWh: 1e9, // always enough fuel to justify search
    });

    sweepVariable('solarScale', current, 1, evaluate, SWEEP_COST_PARAMS, 8760);
    // With 10% growth steps, should land near 5
    expect(current.solarScale).toBeGreaterThan(4);
    expect(current.solarScale).toBeLessThan(6);
  });

  it('stops at physical ceiling when backup reaches zero', () => {
    const current: Record<OptVar, number> = {
      windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0,
    };
    // LCOE always improves but backup hits 0 at scale=3
    const evaluate = (v: Record<OptVar, number>): SweepEvalResult => ({
      lcoe: 100 / v.solarScale,
      backupMWh: v.solarScale < 3 ? 1000 : 0,
    });

    sweepVariable('solarScale', current, 1, evaluate, SWEEP_COST_PARAMS, 8760);
    // Should stop once backup=0, not go further
    expect(current.solarScale).toBeLessThan(5);
  });

  it('handles zero-start battery with seed value', () => {
    const current: Record<OptVar, number> = {
      windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0,
    };
    // Optimum around 5000 MWh, high backup to justify search
    const evaluate = (v: Record<OptVar, number>): SweepEvalResult => ({
      lcoe: (v.batteryCapacityMWh - 5000) ** 2 + 10,
      backupMWh: 1e9,
    });

    sweepVariable('batteryCapacityMWh', current, 0, evaluate, SWEEP_COST_PARAMS, 8760);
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

describe('optimizer with zero gas CAPEX', () => {
  it('produces zero backup when backupCapexPerKW is 0', () => {
    // 24 hours: demand 1000 MW, only 500 MW solar → gap requires backup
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

    expect(result.backupPowerMW).toBe(0);
    expect(result.breakdown.backupCapex).toBe(0);
    expect(result.breakdown.backupOpex).toBe(0);
  });
});
