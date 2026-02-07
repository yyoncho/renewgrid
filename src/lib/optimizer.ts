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
): CostBreakdown {
  const solarCapex = Math.max(0, params.solarScale - 1) * baseSolarMW * costParams.solarCostPerKW * 1000;
  const windCapex = Math.max(0, params.windScale - 1) * baseWindMW * costParams.windCostPerKW * 1000;
  const batteryPowerCapex = params.batteryPowerMW * costParams.batteryCostPerKW * 1000;
  const batteryStorageCapex = params.batteryCapacityMWh * costParams.batteryCostPerKWh * 1000;
  const backupOpex = totalBackupMWh * costParams.backupCostPerMWh;
  return {
    solarCapex,
    windCapex,
    batteryPowerCapex,
    batteryStorageCapex,
    backupOpex,
    totalCost: solarCapex + windCapex + batteryPowerCapex + batteryStorageCapex + backupOpex,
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

export function optimize(config: OptimizeConfig): OptimizeResult {
  const { costParams, bounds, baseSimParams, data, hydroFilling, historicalMinMWh, baseSolarMW, baseWindMW, onProgress } = config;

  const current: Record<OptVar, number> = {
    windScale: (bounds.windScale[0] + bounds.windScale[1]) / 2,
    solarScale: (bounds.solarScale[0] + bounds.solarScale[1]) / 2,
    batteryPowerMW: (bounds.batteryPowerMW[0] + bounds.batteryPowerMW[1]) / 2,
    batteryCapacityMWh: (bounds.batteryCapacityMWh[0] + bounds.batteryCapacityMWh[1]) / 2,
  };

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
    return computeTotalCost(params, costParams, baseSolarMW, baseWindMW, result.stats.totalBackupMWh).totalCost;
  }

  const totalIterations = MAX_ROUNDS * OPT_VARS.length;
  let iteration = 0;
  let bestCost = evaluate(current);

  for (let round = 0; round < MAX_ROUNDS; round++) {
    for (const varName of OPT_VARS) {
      iteration++;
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
      bestCost = evaluate(current);
      onProgress?.(iteration, totalIterations, bestCost);
    }
  }

  // Final evaluation with breakdown
  const finalParams: SimulatorParams = {
    ...baseSimParams,
    ...current,
    backupPowerMW: 99999,
  };
  const finalResult = simulate(data, finalParams, hydroFilling, historicalMinMWh);
  const breakdown = computeTotalCost(finalParams, costParams, baseSolarMW, baseWindMW, finalResult.stats.totalBackupMWh);

  return {
    windScale: Math.round(current.windScale * 10) / 10,
    solarScale: Math.round(current.solarScale * 10) / 10,
    batteryPowerMW: Math.round(current.batteryPowerMW),
    batteryCapacityMWh: Math.round(current.batteryCapacityMWh),
    totalCost: breakdown.totalCost,
    breakdown,
  };
}
