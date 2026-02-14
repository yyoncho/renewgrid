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
const COARSE_PASSES = 3;    // passes to handle variable coupling
const MAX_SWEEP_STEPS = 200; // safety cap per variable per sweep
const GSS_TOLERANCE = 0.02;

// Step sizes for the coarse sweep — no upper bounds, the sweep runs
// until LCOE stops improving.
const STEP_SIZES: Record<OptVar, number> = {
  windScale: 2,
  solarScale: 2,
  batteryPowerMW: 2000,
  batteryCapacityMWh: 50000,
};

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

/** Coarse sweep: step upward from the lower bound until LCOE stops improving.
 *  No upper bound — the search self-limits when adding more capacity hurts.
 *  Tolerates one non-improving step to avoid premature cutoff from bumps. */
export function coarseSweep(
  varName: OptVar,
  current: Record<OptVar, number>,
  bounds: OptimizationBounds,
  evaluate: (values: Record<OptVar, number>) => number,
): void {
  const lo = bounds[varName][0];
  const step = STEP_SIZES[varName];

  // Evaluate at lower bound
  current[varName] = lo;
  let bestCost = evaluate(current);
  let bestVal = lo;
  let stale = 0; // consecutive steps without improvement

  // Step upward, stop after 2 consecutive non-improving steps
  let val = lo;
  let steps = 0;
  while (stale < 2 && steps < MAX_SWEEP_STEPS) {
    val += step;
    steps++;
    current[varName] = val;
    const cost = evaluate(current);
    if (cost < bestCost) {
      bestCost = cost;
      bestVal = val;
      stale = 0;
    } else {
      stale++;
    }
  }

  current[varName] = bestVal;
}

/** GSS refinement: narrow down one variable in a ±1 step window around the
 *  coarse optimum to find the precise value. */
export function gssRefine(
  varName: OptVar,
  current: Record<OptVar, number>,
  bounds: OptimizationBounds,
  evaluate: (values: Record<OptVar, number>) => number,
): void {
  const lo = bounds[varName][0];
  const step = STEP_SIZES[varName];

  // Refine in a window around the current best (±1 coarse step), clamped to lower bound
  let a = Math.max(lo, current[varName] - step);
  let b = current[varName] + step;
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

  // Check midpoint + lower bound (optimum might be exactly at the minimum)
  const mid = (a + b) / 2;
  current[varName] = mid;
  let bestCost = evaluate(current);
  let bestVal = mid;

  current[varName] = lo;
  const loCost = evaluate(current);
  if (loCost < bestCost) {
    bestCost = loCost;
    bestVal = lo;
  }

  current[varName] = bestVal;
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

  // Phase 1: Coarse sweeps — step each variable upward from the lower
  // bound, stop as soon as LCOE stops improving.  Multiple passes handle
  // coupling (optimal battery depends on solar/wind and vice versa).
  const totalSteps = COARSE_PASSES + 1; // +1 for refinement
  const current: Record<OptVar, number> = {
    windScale: bounds.windScale[0],
    solarScale: bounds.solarScale[0],
    batteryPowerMW: bounds.batteryPowerMW[0],
    batteryCapacityMWh: bounds.batteryCapacityMWh[0],
  };

  for (let pass = 0; pass < COARSE_PASSES; pass++) {
    for (const varName of OPT_VARS) {
      coarseSweep(varName, current, bounds, evaluate);
    }
    onProgress?.(pass + 1, totalSteps, evaluate(current), current);
  }

  // Phase 2: GSS refinement — narrow down each variable in a tight
  // window around the coarse optimum.
  for (const varName of OPT_VARS) {
    gssRefine(varName, current, bounds, evaluate);
  }

  const bestCost = evaluate(current);
  onProgress?.(totalSteps, totalSteps, bestCost, current);

  const final = deriveBackupAndCostFast(current, pre, baseSimParams, costParams, backupCap);

  return {
    windScale: Math.round(current.windScale * 10) / 10,
    solarScale: Math.round(current.solarScale * 10) / 10,
    batteryPowerMW: Math.round(current.batteryPowerMW),
    batteryCapacityMWh: Math.round(current.batteryCapacityMWh),
    backupPowerMW: final.backupPowerMW,
    totalCost: final.breakdown.totalCost,
    breakdown: final.breakdown,
  };
}
