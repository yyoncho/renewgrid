import type { SimulatorParams } from '../types/simulator';
import type { HourlyRecord, HydroFillingRecord } from '../types';
import type { CostParams, OptimizationBounds, CostBreakdown } from '../types/optimizer';
import { simulate } from './simulate';

const RESPHI = 2 - (1 + Math.sqrt(5)) / 2; // ~0.382

export function computeTotalCost(
  params: SimulatorParams,
  costParams: CostParams,
  baseSolarMW: number,
  baseWindMW: number,
  totalBackupMWh: number,
  totalCurtailedMWh = 0,
): CostBreakdown {
  const solarCapex = Math.max(0, params.solarScale - 1) * baseSolarMW * costParams.solarCostPerKW * 1000;
  const windCapex = Math.max(0, params.windScale - 1) * baseWindMW * costParams.windCostPerKW * 1000;
  const batteryPowerCapex = params.batteryPowerMW * costParams.batteryCostPerKW * 1000;
  // Only charge CAPEX for battery capacity above the existing baseline
  const newBatteryMWh = Math.max(0, params.batteryCapacityMWh - costParams.existingBatteryMWh);
  const batteryStorageCapex = newBatteryMWh * costParams.batteryCostPerKWh * 1000;
  // Annualize: compare CAPEX over lifetime with total OPEX over lifetime
  const backupOpex = totalBackupMWh * costParams.backupCostPerMWh * costParams.amortizationYears;
  // Export revenue offsets cost (annualized)
  const exportRevenue = totalCurtailedMWh * costParams.exportPricePerMWh * costParams.amortizationYears;
  return {
    solarCapex,
    windCapex,
    batteryPowerCapex,
    batteryStorageCapex,
    backupOpex,
    exportRevenue,
    totalCost: solarCapex + windCapex + batteryPowerCapex + batteryStorageCapex + backupOpex - exportRevenue,
  };
}

type OptVar = 'windScale' | 'solarScale' | 'batteryPowerMW' | 'batteryCapacityMWh';
const OPT_VARS: OptVar[] = ['windScale', 'solarScale', 'batteryPowerMW', 'batteryCapacityMWh'];
const MAX_ROUNDS = 3;
const GSS_TOLERANCE = 0.02;

export interface OptimizeConfig {
  costParams: CostParams;
  bounds: OptimizationBounds;
  baseSimParams: SimulatorParams;
  data: HourlyRecord[];
  hydroFilling?: HydroFillingRecord[];
  historicalMinMWh: number;
  baseSolarMW: number;
  baseWindMW: number;
  onProgress?: (iteration: number, totalIterations: number, bestCost: number) => void;
}

export interface OptimizeResult {
  windScale: number;
  solarScale: number;
  batteryPowerMW: number;
  batteryCapacityMWh: number;
  totalCost: number;
  breakdown: CostBreakdown;
}

// Multi-start coordinate descent: run from several starting points to avoid
// local minima caused by strong coupling between variables
const STARTING_POINTS: Record<OptVar, number>[] = [
  { windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0 },
  { windScale: 5, solarScale: 10, batteryPowerMW: 10000, batteryCapacityMWh: 50000 },
  { windScale: 15, solarScale: 5, batteryPowerMW: 10000, batteryCapacityMWh: 50000 },
  { windScale: 5, solarScale: 15, batteryPowerMW: 5000, batteryCapacityMWh: 30000 },
  { windScale: 10, solarScale: 10, batteryPowerMW: 20000, batteryCapacityMWh: 100000 },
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
  const { costParams, bounds, baseSimParams, data, hydroFilling, historicalMinMWh, baseSolarMW, baseWindMW, onProgress } = config;

  function evaluate(values: Record<OptVar, number>): number {
    const params: SimulatorParams = {
      ...baseSimParams,
      windScale: values.windScale,
      solarScale: values.solarScale,
      batteryPowerMW: values.batteryPowerMW,
      batteryCapacityMWh: values.batteryCapacityMWh,
      backupPowerMW: 99999,
    };
    const result = simulate(data, params, hydroFilling, historicalMinMWh);
    return computeTotalCost(params, costParams, baseSolarMW, baseWindMW, result.stats.totalBackupMWh, result.stats.totalCurtailedMWh).totalCost;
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
    };

    const result = coordinateDescent(clamped, bounds, evaluate);

    if (!bestResult || result.cost < bestResult.cost) {
      bestResult = result;
    }

    onProgress?.(i + 1, totalStarts, bestResult.cost);
  }

  // Final evaluation with breakdown
  const finalValues = bestResult!.values;
  const finalParams: SimulatorParams = {
    ...baseSimParams,
    windScale: finalValues.windScale,
    solarScale: finalValues.solarScale,
    batteryPowerMW: finalValues.batteryPowerMW,
    batteryCapacityMWh: finalValues.batteryCapacityMWh,
    backupPowerMW: 99999,
  };
  const finalResult = simulate(data, finalParams, hydroFilling, historicalMinMWh);
  const breakdown = computeTotalCost(finalParams, costParams, baseSolarMW, baseWindMW, finalResult.stats.totalBackupMWh, finalResult.stats.totalCurtailedMWh);

  return {
    windScale: Math.round(finalValues.windScale * 10) / 10,
    solarScale: Math.round(finalValues.solarScale * 10) / 10,
    batteryPowerMW: Math.round(finalValues.batteryPowerMW),
    batteryCapacityMWh: Math.round(finalValues.batteryCapacityMWh),
    totalCost: breakdown.totalCost,
    breakdown,
  };
}
