import type { SimulatorParams } from '../types/simulator';
import type { HourlyRecord, HydroFillingRecord } from '../types';
import type { CostParams, OptimizationBounds, CostBreakdown } from '../types/optimizer';
import { preprocessForOptimizer, simulateFast } from './simulate';
import type { PreprocessedData, FastSimParams, SimStats } from './simulate';

const RESPHI = 2 - (1 + Math.sqrt(5)) / 2; // ~0.382

export function computeTotalCost(
  params: SimulatorParams,
  costParams: CostParams,
  totalBackupMWh: number,
  totalCurtailedMWh = 0,
  totalUnmetMWh = 0,
  totalDemandMWh = 0,
  simHours = 8760,
): CostBreakdown {
  // simYears: how many years the simulation covers (for annualizing sim totals)
  const simYears = Math.max(1, simHours / 8760);

  const solarCapex = Math.max(0, params.solarScale - 1) * costParams.installedSolarMW * costParams.solarCostPerKW * 1000;
  const windCapex = Math.max(0, params.windScale - 1) * costParams.installedWindMW * costParams.windCostPerKW * 1000;
  // Solar/Wind O&M (annualized over lifetime) — applied to total scaled capacity
  const solarOpex = params.solarScale * costParams.installedSolarMW * costParams.solarOpexPerKWYear * 1000 * costParams.amortizationYears;
  const windOpex = params.windScale * costParams.installedWindMW * costParams.windOpexPerKWYear * 1000 * costParams.amortizationYears;
  // Only charge CAPEX for battery capacity above the existing baseline
  const newBatteryMWh = Math.max(0, params.batteryCapacityMWh - costParams.existingBatteryMWh);
  const batteryCapex = newBatteryMWh * costParams.batteryCostPerKWh * 1000;
  // Gas turbine CAPEX
  const backupCapex = params.backupPowerMW * costParams.backupCapexPerKW * 1000;
  // Sim totals are for the full sim period — annualize by dividing by simYears,
  // then multiply by amortizationYears for lifetime cost
  const annualFactor = costParams.amortizationYears / simYears;
  const backupOpex = totalBackupMWh * costParams.backupCostPerMWh * annualFactor;
  // Export revenue offsets cost (annualized)
  const exportRevenue = totalCurtailedMWh * costParams.exportPricePerMWh * annualFactor;
  // VOLL penalty for unmet demand (annualized)
  const vollCost = totalUnmetMWh * costParams.vollPerMWh * annualFactor;
  // Capacity payment revenue for gas turbine availability (annualized)
  const capacityRevenue = params.backupPowerMW * costParams.capacityPaymentPerKWYear * 1000 * costParams.amortizationYears;
  const totalCost = solarCapex + windCapex + solarOpex + windOpex + batteryCapex + backupCapex + backupOpex + vollCost - exportRevenue - capacityRevenue;
  // LCOE: total lifetime cost / useful energy served (demand minus unmet)
  const annualServedMWh = Math.max(0, totalDemandMWh - totalUnmetMWh) / simYears;
  const lifetimeServedMWh = annualServedMWh * costParams.amortizationYears;
  const lcoe = lifetimeServedMWh > 0 ? totalCost / lifetimeServedMWh : 0;
  return {
    solarCapex,
    windCapex,
    solarOpex,
    windOpex,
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

// Optimizer searches over renewables + battery; backup is derived as the
// minimum gas capacity needed for zero unmet demand given those choices.
type OptVar = 'windScale' | 'solarScale' | 'batteryPowerMW' | 'batteryCapacityMWh';
const OPT_VARS: OptVar[] = ['windScale', 'solarScale', 'batteryPowerMW', 'batteryCapacityMWh'];
const MAX_ROUNDS = 5;
const REFINE_ROUNDS = 3;
const GSS_TOLERANCE = 0.02;

export interface OptimizeConfig {
  costParams: CostParams;
  bounds: OptimizationBounds;
  baseSimParams: SimulatorParams;
  data: HourlyRecord[];
  hydroFilling?: HydroFillingRecord[];
  historicalMinMWh: number;
  onProgress?: (iteration: number, totalIterations: number, bestCost: number, bestValues?: Record<OptVar, number>) => void;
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

// Generate diverse starting points based on actual bounds.
// Includes boundary extremes so the optimizer finds good solutions
// even when some costs are near zero (e.g. free wind, free batteries).
function buildStartingPoints(bounds: OptimizationBounds): Record<OptVar, number>[] {
  const lo = (v: OptVar) => bounds[v][0];
  const hi = (v: OptVar) => bounds[v][1];
  const mid = (v: OptVar) => (bounds[v][0] + bounds[v][1]) / 2;

  return [
    // Baseline: current capacity
    { windScale: lo('windScale'), solarScale: lo('solarScale'),
      batteryPowerMW: lo('batteryPowerMW'), batteryCapacityMWh: lo('batteryCapacityMWh') },
    // Moderate build-outs
    { windScale: 5, solarScale: 10, batteryPowerMW: 10000, batteryCapacityMWh: 50000 },
    { windScale: 15, solarScale: 5, batteryPowerMW: 10000, batteryCapacityMWh: 50000 },
    { windScale: 5, solarScale: 15, batteryPowerMW: 5000, batteryCapacityMWh: 30000 },
    { windScale: 10, solarScale: 10, batteryPowerMW: 20000, batteryCapacityMWh: 100000 },
    // Storage-heavy: explore weekly/monthly battery storage
    { windScale: 10, solarScale: 10, batteryPowerMW: 10000, batteryCapacityMWh: 2000000 },
    // Max wind — finds optimum when wind is very cheap/free
    { windScale: hi('windScale'), solarScale: lo('solarScale'),
      batteryPowerMW: mid('batteryPowerMW'), batteryCapacityMWh: mid('batteryCapacityMWh') },
    // Max solar — finds optimum when solar is very cheap/free
    { windScale: lo('windScale'), solarScale: hi('solarScale'),
      batteryPowerMW: mid('batteryPowerMW'), batteryCapacityMWh: mid('batteryCapacityMWh') },
    // Max battery — finds optimum when battery is very cheap/free
    { windScale: mid('windScale'), solarScale: mid('solarScale'),
      batteryPowerMW: hi('batteryPowerMW'), batteryCapacityMWh: hi('batteryCapacityMWh') },
    // Max renewables, no battery — cheap wind+solar, expensive battery
    { windScale: hi('windScale'), solarScale: hi('solarScale'),
      batteryPowerMW: lo('batteryPowerMW'), batteryCapacityMWh: lo('batteryCapacityMWh') },
    // Max everything — all components very cheap/free
    { windScale: hi('windScale'), solarScale: hi('solarScale'),
      batteryPowerMW: hi('batteryPowerMW'), batteryCapacityMWh: hi('batteryCapacityMWh') },
  ];
}

export function coordinateDescent(
  start: Record<OptVar, number>,
  bounds: OptimizationBounds,
  evaluate: (values: Record<OptVar, number>) => number,
  rounds = MAX_ROUNDS,
): { values: Record<OptVar, number>; cost: number } {
  const current = { ...start };

  for (let round = 0; round < rounds; round++) {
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

      // Check GSS midpoint + both boundary values — the optimum may sit
      // exactly at a bound (e.g. wind=1x when gas is free, battery=0 when
      // battery is expensive).  GSS only probes interior points so it
      // can't find boundary optima without this step.
      const candidates = [(a + b) / 2, bounds[varName][0], bounds[varName][1]];
      let bestVal = candidates[0]!;
      current[varName] = bestVal;
      let bestCost = evaluate(current);
      for (let c = 1; c < candidates.length; c++) {
        current[varName] = candidates[c]!;
        const cost = evaluate(current);
        if (cost < bestCost) {
          bestCost = cost;
          bestVal = candidates[c]!;
        }
      }
      current[varName] = bestVal;
    }
  }

  return { values: current, cost: evaluate(current) };
}

/** Fast path: derive backup and cost using preprocessed data (no per-hour allocation). */
function deriveBackupAndCostFast(
  values: Record<OptVar, number>,
  pre: PreprocessedData,
  baseSimParams: SimulatorParams,
  costParams: CostParams,
  backupCap: number,
): { backupPowerMW: number; cost: number; lcoe: number; breakdown: CostBreakdown; stats: SimStats } {
  const fp: FastSimParams = {
    windScale: values.windScale,
    solarScale: values.solarScale,
    batteryPowerMW: values.batteryPowerMW,
    batteryCapacityMWh: values.batteryCapacityMWh,
    backupPowerMW: 0,
  };

  const simParams: SimulatorParams = {
    ...baseSimParams,
    ...fp,
  };

  // When gas CAPEX is 0, no backup is available
  if (costParams.backupCapexPerKW <= 0) {
    const stats = simulateFast(pre, fp);
    const breakdown = computeTotalCost(
      simParams, costParams,
      stats.totalBackupMWh, stats.totalCurtailedMWh,
      stats.totalUnmetMWh, stats.totalDemandMWh,
      pre.length,
    );
    return { backupPowerMW: 0, cost: breakdown.totalCost, lcoe: breakdown.lcoe, breakdown, stats };
  }

  // Probe with unlimited backup to find peak gap
  fp.backupPowerMW = 1e9;
  const probeStats = simulateFast(pre, fp);
  const derivedBackup = Math.min(Math.ceil(probeStats.maxBackupGenMW), backupCap);

  // If capped, re-simulate for accurate unmet demand
  fp.backupPowerMW = derivedBackup;
  const finalStats = derivedBackup < probeStats.maxBackupGenMW
    ? simulateFast(pre, fp)
    : probeStats;

  simParams.backupPowerMW = derivedBackup;
  const breakdown = computeTotalCost(
    simParams, costParams,
    finalStats.totalBackupMWh, finalStats.totalCurtailedMWh,
    finalStats.totalUnmetMWh, finalStats.totalDemandMWh,
    pre.length,
  );
  return { backupPowerMW: derivedBackup, cost: breakdown.totalCost, lcoe: breakdown.lcoe, breakdown, stats: finalStats };
}

export function optimize(config: OptimizeConfig): OptimizeResult {
  const { costParams, bounds, baseSimParams, data, hydroFilling, historicalMinMWh, onProgress } = config;
  const backupCap = bounds.backupPowerMW[1];

  // Preprocess data once — avoids repeated date filtering, generation key
  // iteration, and object allocation on every evaluate() call.
  const pre = preprocessForOptimizer(data, baseSimParams, hydroFilling, historicalMinMWh);

  function evaluate(values: Record<OptVar, number>): number {
    return deriveBackupAndCostFast(values, pre, baseSimParams, costParams, backupCap).lcoe;
  }

  const startingPoints = buildStartingPoints(bounds);
  // +1 for the refinement pass on the best result
  const totalSteps = startingPoints.length + 1;
  let bestResult: { values: Record<OptVar, number>; cost: number } | null = null;

  for (let i = 0; i < startingPoints.length; i++) {
    const start = startingPoints[i]!;
    // Clamp starting point to bounds (for the hardcoded moderate points)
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

    onProgress?.(i + 1, totalSteps, bestResult.cost, bestResult.values);
  }

  // Refinement: take the best result and do extra rounds of coordinate
  // descent to resolve coupling between variables at the optimum
  const refined = coordinateDescent(bestResult!.values, bounds, evaluate, REFINE_ROUNDS);
  if (refined.cost < bestResult!.cost) {
    bestResult = refined;
  }
  onProgress?.(totalSteps, totalSteps, bestResult!.cost, bestResult!.values);

  const finalValues = bestResult!.values;
  const final = deriveBackupAndCostFast(finalValues, pre, baseSimParams, costParams, backupCap);

  return {
    windScale: Math.round(finalValues.windScale * 10) / 10,
    solarScale: Math.round(finalValues.solarScale * 10) / 10,
    batteryPowerMW: Math.round(finalValues.batteryPowerMW),
    batteryCapacityMWh: Math.round(finalValues.batteryCapacityMWh),
    backupPowerMW: final.backupPowerMW,
    totalCost: final.breakdown.totalCost,
    breakdown: final.breakdown,
  };
}
