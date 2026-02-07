import type { SimulatorParams } from '../types/simulator';
import type { HourlyRecord, HydroFillingRecord } from '../types';
import type { CostParams, OptimizationBounds, CostBreakdown } from '../types/optimizer';
import { simulate } from './simulate';

const RESPHI = 2 - (1 + Math.sqrt(5)) / 2; // ~0.382

export function computeTotalCost(
  params: SimulatorParams,
  costParams: CostParams,
  totalBackupMWh: number,
  totalCurtailedMWh = 0,
  totalUnmetMWh = 0,
  totalDemandMWh = 0,
): CostBreakdown {
  const solarCapex = Math.max(0, params.solarScale - 1) * costParams.installedSolarMW * costParams.solarCostPerKW * 1000;
  const windCapex = Math.max(0, params.windScale - 1) * costParams.installedWindMW * costParams.windCostPerKW * 1000;
  // Only charge CAPEX for battery capacity above the existing baseline
  const newBatteryMWh = Math.max(0, params.batteryCapacityMWh - costParams.existingBatteryMWh);
  const batteryCapex = newBatteryMWh * costParams.batteryCostPerKWh * 1000;
  // Gas turbine CAPEX
  const backupCapex = params.backupPowerMW * costParams.backupCapexPerKW * 1000;
  // Annualize: compare CAPEX over lifetime with total OPEX over lifetime
  const backupOpex = totalBackupMWh * costParams.backupCostPerMWh * costParams.amortizationYears;
  // Export revenue offsets cost (annualized)
  const exportRevenue = totalCurtailedMWh * costParams.exportPricePerMWh * costParams.amortizationYears;
  // VOLL penalty for unmet demand (annualized)
  const vollCost = totalUnmetMWh * costParams.vollPerMWh * costParams.amortizationYears;
  // Capacity payment revenue for gas turbine availability (annualized)
  const capacityRevenue = params.backupPowerMW * costParams.capacityPaymentPerKWYear * 1000 * costParams.amortizationYears;
  const totalCost = solarCapex + windCapex + batteryCapex + backupCapex + backupOpex + vollCost - exportRevenue - capacityRevenue;
  // LCOE: total lifetime cost / total lifetime energy delivered
  const demandServedMWh = totalDemandMWh - totalUnmetMWh;
  const lifetimeServedMWh = demandServedMWh * costParams.amortizationYears;
  const lcoe = lifetimeServedMWh > 0 ? totalCost / lifetimeServedMWh : 0;
  return {
    solarCapex,
    windCapex,
    batteryCapex,
    backupCapex,
    backupOpex,
    exportRevenue,
    vollCost,
    capacityRevenue,
    totalCost,
    lcoe,
  };
}

type OptVar = 'windScale' | 'solarScale' | 'batteryPowerMW' | 'batteryCapacityMWh' | 'backupPowerMW';
const OPT_VARS: OptVar[] = ['windScale', 'solarScale', 'batteryPowerMW', 'batteryCapacityMWh', 'backupPowerMW'];
const MAX_ROUNDS = 3;
const GSS_TOLERANCE = 0.02;

export interface OptimizeConfig {
  costParams: CostParams;
  bounds: OptimizationBounds;
  baseSimParams: SimulatorParams;
  data: HourlyRecord[];
  hydroFilling?: HydroFillingRecord[];
  historicalMinMWh: number;
  onProgress?: (iteration: number, totalIterations: number, bestCost: number) => void;
}

export interface OptimizeResult {
  windScale: number;
  solarScale: number;
  batteryPowerMW: number;
  batteryCapacityMWh: number;
  backupPowerMW: number;
  totalCost: number;
  breakdown: CostBreakdown;
}

// Multi-start coordinate descent: run from several starting points to avoid
// local minima caused by strong coupling between variables
const STARTING_POINTS: Record<OptVar, number>[] = [
  { windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 5000 },
  { windScale: 5, solarScale: 10, batteryPowerMW: 10000, batteryCapacityMWh: 50000, backupPowerMW: 2000 },
  { windScale: 15, solarScale: 5, batteryPowerMW: 10000, batteryCapacityMWh: 50000, backupPowerMW: 1000 },
  { windScale: 5, solarScale: 15, batteryPowerMW: 5000, batteryCapacityMWh: 30000, backupPowerMW: 3000 },
  { windScale: 10, solarScale: 10, batteryPowerMW: 20000, batteryCapacityMWh: 100000, backupPowerMW: 500 },
];

function coordinateDescent(
  start: Record<OptVar, number>,
  bounds: OptimizationBounds,
  evaluate: (values: Record<OptVar, number>) => number,
): { values: Record<OptVar, number>; cost: number } {
  const current = { ...start };

  for (let round = 0; round < MAX_ROUNDS; round++) {
    for (const varName of OPT_VARS) {
      let a = bounds[varName][0];
      let b = bounds[varName][1];
      const absTol = (b - a) * GSS_TOLERANCE;

      while (b - a > absTol) {
        const x1 = a + RESPHI * (b - a);
        const x2 = b - RESPHI * (b - a);

        current[varName] = x1;
        const f1 = evaluate(current);

        current[varName] = x2;
        const f2 = evaluate(current);

        if (f1 < f2) {
          b = x2;
        } else {
          a = x1;
        }
      }

      current[varName] = (a + b) / 2;
    }
  }

  return { values: current, cost: evaluate(current) };
}

export function optimize(config: OptimizeConfig): OptimizeResult {
  const { costParams, bounds, baseSimParams, data, hydroFilling, historicalMinMWh, onProgress } = config;

  function evaluate(values: Record<OptVar, number>): number {
    const params: SimulatorParams = {
      ...baseSimParams,
      windScale: values.windScale,
      solarScale: values.solarScale,
      batteryPowerMW: values.batteryPowerMW,
      batteryCapacityMWh: values.batteryCapacityMWh,
      backupPowerMW: values.backupPowerMW,
    };
    const result = simulate(data, params, hydroFilling, historicalMinMWh);
    return computeTotalCost(params, costParams, result.stats.totalBackupMWh, result.stats.totalCurtailedMWh, result.stats.totalUnmetMWh, result.stats.totalDemandMWh).totalCost;
  }

  const totalStarts = STARTING_POINTS.length;
  let bestResult: { values: Record<OptVar, number>; cost: number } | null = null;

  for (let i = 0; i < totalStarts; i++) {
    const start = STARTING_POINTS[i]!;
    // Clamp starting point to bounds
    const clamped: Record<OptVar, number> = {
      windScale: Math.max(bounds.windScale[0], Math.min(bounds.windScale[1], start.windScale)),
      solarScale: Math.max(bounds.solarScale[0], Math.min(bounds.solarScale[1], start.solarScale)),
      batteryPowerMW: Math.max(bounds.batteryPowerMW[0], Math.min(bounds.batteryPowerMW[1], start.batteryPowerMW)),
      batteryCapacityMWh: Math.max(bounds.batteryCapacityMWh[0], Math.min(bounds.batteryCapacityMWh[1], start.batteryCapacityMWh)),
      backupPowerMW: Math.max(bounds.backupPowerMW[0], Math.min(bounds.backupPowerMW[1], start.backupPowerMW)),
    };

    const result = coordinateDescent(clamped, bounds, evaluate);

    if (!bestResult || result.cost < bestResult.cost) {
      bestResult = result;
    }

    onProgress?.(i + 1, totalStarts, bestResult.cost);
  }

  // Final evaluation: bump backup to eliminate any residual unmet demand
  const finalValues = bestResult!.values;
  let finalParams: SimulatorParams = {
    ...baseSimParams,
    windScale: finalValues.windScale,
    solarScale: finalValues.solarScale,
    batteryPowerMW: finalValues.batteryPowerMW,
    batteryCapacityMWh: finalValues.batteryCapacityMWh,
    backupPowerMW: finalValues.backupPowerMW,
  };
  let finalResult = simulate(data, finalParams, hydroFilling, historicalMinMWh);

  // If there's any unmet demand, increase backup power to cover the peak gap
  if (finalResult.stats.maxUnmetMW > 0) {
    finalParams = {
      ...finalParams,
      backupPowerMW: finalParams.backupPowerMW + Math.ceil(finalResult.stats.maxUnmetMW),
    };
    finalResult = simulate(data, finalParams, hydroFilling, historicalMinMWh);
  }

  const breakdown = computeTotalCost(finalParams, costParams, finalResult.stats.totalBackupMWh, finalResult.stats.totalCurtailedMWh, finalResult.stats.totalUnmetMWh, finalResult.stats.totalDemandMWh);

  return {
    windScale: Math.round(finalValues.windScale * 10) / 10,
    solarScale: Math.round(finalValues.solarScale * 10) / 10,
    batteryPowerMW: Math.round(finalValues.batteryPowerMW),
    batteryCapacityMWh: Math.round(finalValues.batteryCapacityMWh),
    backupPowerMW: Math.round(finalParams.backupPowerMW),
    totalCost: breakdown.totalCost,
    breakdown,
  };
}
