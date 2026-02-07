import { describe, it, expect } from 'vitest';
import { computeTotalCost } from './optimizer';
import { DEFAULT_COST_PARAMS } from '../types/optimizer';
import { DEFAULT_PARAMS } from '../types/simulator';
import type { SimulatorParams } from '../types/simulator';

const BASE_PARAMS: SimulatorParams = { ...DEFAULT_PARAMS };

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
    const cost = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 0);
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
    const cost = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 100);
    expect(cost.vollCost).toBe(100 * DEFAULT_COST_PARAMS.vollPerMWh * DEFAULT_COST_PARAMS.amortizationYears);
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
    const withUnmet = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 1000);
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
      ...DEFAULT_COST_PARAMS,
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

  it('LCOE = total cost / lifetime energy delivered', () => {
    // backupOpex: 1000 MWh * 120 EUR/MWh * 25 years = 3M EUR
    // demand served: 5000 MWh/year * 25 years = 125,000 MWh
    // LCOE = 3,000,000 / 125,000 = 24 EUR/MWh
    const params: SimulatorParams = { ...ZERO_PARAMS, backupPowerMW: 5000 };
    const cost = computeTotalCost(params, DEFAULT_COST_PARAMS, 1000, 0, 0, 5000);
    expect(cost.lcoe).toBeCloseTo(cost.totalCost / (5000 * DEFAULT_COST_PARAMS.amortizationYears));
  });

  it('LCOE is zero when no demand is served', () => {
    const cost = computeTotalCost(ZERO_PARAMS, DEFAULT_COST_PARAMS, 0, 0, 0, 0);
    expect(cost.lcoe).toBe(0);
  });

  it('LCOE excludes unmet demand from delivered energy', () => {
    // totalDemand=10000, unmet=2000 → served=8000
    // backupCapex: 1000 MW * 500 EUR/kW * 1000 = 500M
    // LCOE = 500M / (8000 * 25) = 2500 EUR/MWh
    const params: SimulatorParams = { ...ZERO_PARAMS, backupPowerMW: 1000 };
    const cost = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 2000, 10000);
    const servedLifetime = (10000 - 2000) * DEFAULT_COST_PARAMS.amortizationYears;
    expect(cost.lcoe).toBeCloseTo(cost.totalCost / servedLifetime);
  });

  it('export revenue lowers LCOE', () => {
    const params: SimulatorParams = { ...ZERO_PARAMS, backupPowerMW: 1000 };
    const noExport = computeTotalCost(params, { ...DEFAULT_COST_PARAMS, exportPricePerMWh: 0 }, 0, 5000, 0, 10000);
    const withExport = computeTotalCost(params, { ...DEFAULT_COST_PARAMS, exportPricePerMWh: 50 }, 0, 5000, 0, 10000);
    expect(withExport.lcoe).toBeLessThan(noExport.lcoe);
  });

  it('curtailment with zero export price does not affect LCOE', () => {
    const params: SimulatorParams = { ...ZERO_PARAMS, backupPowerMW: 1000 };
    const noCurtail = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 0, 10000);
    const withCurtail = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 5000, 0, 10000);
    // exportPricePerMWh defaults to 0, so curtailment earns nothing
    expect(withCurtail.lcoe).toBe(noCurtail.lcoe);
  });
});
