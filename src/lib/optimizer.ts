import type { SimulatorParams } from '../types/simulator';
import type { HourlyRecord, HydroFillingRecord } from '../types';
import type { CostParams, OptimizationBounds, CostBreakdown } from '../types/optimizer';
import { preprocessForOptimizer, simulateFast } from './simulate';
import type { PreprocessedData, FastSimParams, SimStats } from './simulate';

export function computeTotalCost(
  params: SimulatorParams,
  costParams: CostParams,
  totalBackupMWh: number,
  totalCurtailedMWh = 0,
  totalUnmetMWh = 0,
  totalRenewableDemandMWh = 0,  // Demand gap our renewable system needs to serve
  simHours = 8760,
): CostBreakdown {
  // simYears: how many years the simulation covers (for annualizing sim totals)
  const simYears = Math.max(1, simHours / 8760);

  // Calculate Capital Recovery Factor (CRF) for proper LCOE accounting
  // CRF converts one-time CAPEX into equivalent annual payment over project life
  const i = costParams.discountRate;
  const n = costParams.amortizationYears;
  const crf = i > 0 ? (i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1) : 1 / n;

  // CAPEX annualized via CRF, then multiplied by amortizationYears for lifetime cost
  const solarCapex = Math.max(0, params.solarScale - 1) * costParams.installedSolarMW * costParams.solarCostPerKW * 1000 * crf * costParams.amortizationYears;
  const windCapex = Math.max(0, params.windScale - 1) * costParams.installedWindMW * costParams.windCostPerKW * 1000 * crf * costParams.amortizationYears;
  // Solar/Wind O&M (annualized over lifetime) — applied to total scaled capacity
  const solarOpex = params.solarScale * costParams.installedSolarMW * costParams.solarOpexPerKWYear * 1000 * costParams.amortizationYears;
  const windOpex = params.windScale * costParams.installedWindMW * costParams.windOpexPerKWYear * 1000 * costParams.amortizationYears;
  // Only charge CAPEX for battery capacity above the existing baseline
  const newBatteryMWh = Math.max(0, params.batteryCapacityMWh - costParams.existingBatteryMWh);
  const batteryCapex = newBatteryMWh * costParams.batteryCostPerKWh * 1000 * crf * costParams.amortizationYears;
  const batteryPowerCapex = params.batteryPowerMW * costParams.batteryPowerCostPerKW * 1000 * crf * costParams.amortizationYears;
  // Battery O&M (annualized over lifetime) — applied to total capacity
  const batteryOpex = params.batteryCapacityMWh * costParams.batteryOpexPerKWhYear * 1000 * costParams.amortizationYears;
  // Gas turbine CAPEX
  const backupCapex = params.backupPowerMW * costParams.backupCapexPerKW * 1000 * crf * costParams.amortizationYears;
  // Sim totals are for the full sim period — annualize by dividing by simYears,
  // then multiply by amortizationYears for lifetime cost
  const annualFactor = costParams.amortizationYears / simYears;
  const backupOpex = totalBackupMWh * costParams.backupCostPerMWh * annualFactor;
  // Export revenue offsets cost (annualized)
  const exportRevenue = totalCurtailedMWh * costParams.exportPricePerMWh * annualFactor;
  // Capacity payment revenue for gas turbine availability (annualized)
  const capacityRevenue = params.backupPowerMW * costParams.capacityPaymentPerKWYear * 1000 * costParams.amortizationYears;
  const totalCost = solarCapex + windCapex + solarOpex + windOpex + batteryCapex + batteryPowerCapex + batteryOpex + backupCapex + backupOpex - exportRevenue - capacityRevenue;
  // LCOE: total lifetime cost / useful energy served (renewable demand minus unmet)
  const annualServedMWh = Math.max(0, totalRenewableDemandMWh - totalUnmetMWh) / simYears;
  const lifetimeServedMWh = annualServedMWh * costParams.amortizationYears;
  const lcoe = lifetimeServedMWh > 0 ? totalCost / lifetimeServedMWh : (totalCost > 0 ? Infinity : 0);
  return {
    solarCapex,
    windCapex,
    solarOpex,
    windOpex,
    batteryCapex,
    batteryPowerCapex,
    batteryOpex,
    backupCapex,
    backupOpex,
    exportRevenue,
    capacityRevenue,
    totalCost,
    lcoe,
  };
}

// Optimizer searches over renewables + battery; backup is derived as the
// minimum gas capacity needed for zero unmet demand given those choices.
type OptVar = 'windScale' | 'solarScale' | 'batteryPowerMW' | 'batteryCapacityMWh';
const SWEEP_PASSES = 3;       // passes to handle variable coupling
const MAX_SWEEP_STEPS = 200;  // safety cap per variable per sweep
const GROWTH_RATE = 1.1;      // 10% geometric growth per step

// Starting seeds for zero-start variables (geometric growth needs a non-zero base)
const SEED: Partial<Record<OptVar, number>> = {
  batteryCapacityMWh: 1500,
  batteryPowerMW: 500,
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

export interface SweepEvalResult {
  lcoe: number;
  backupMWh: number;
}

/** Scan all candidate values for a variable, searching until hitting physical
 *  or economic ceiling. Physical ceiling = 100% renewable (zero backup).
 *  Economic ceiling = marginal CAPEX exceeds marginal backup fuel savings.
 *  Picks the candidate with minimum LCOE. */
export function sweepVariable(
  varName: OptVar,
  current: Record<OptVar, number>,
  lo: number,
  evaluate: (values: Record<OptVar, number>) => SweepEvalResult,
  costParams: CostParams,
  simHours: number,
): void {
  const simYears = Math.max(1, simHours / 8760);
  let bestLcoe = Infinity;
  let bestVal = lo;

  // Evaluate at lower bound (no build-out might be optimal)
  current[varName] = lo;
  const loResult = evaluate(current);
  if (loResult.lcoe < bestLcoe) {
    bestLcoe = loResult.lcoe;
    bestVal = lo;
  }

  // Start geometric growth from seed (for zero-start vars) or lower bound
  let val = lo > 0 ? lo : (SEED[varName] ?? 1);
  let prevBackupMWh = loResult.backupMWh;

  for (let step = 0; step < MAX_SWEEP_STEPS; step++) {
    const nextVal = val * GROWTH_RATE;
    current[varName] = nextVal;
    const result = evaluate(current);

    if (result.lcoe < bestLcoe) {
      bestLcoe = result.lcoe;
      bestVal = nextVal;
    }

    // Cutoff 1: Physical ceiling - achieved 100% renewable (zero backup)
    if (result.backupMWh === 0) {
      console.log(`[${varName}] Physical ceiling at ${nextVal.toFixed(2)}`);
      break;
    }

    // Cutoff 2: Economic ceiling - stop when we're not saving ANY fuel
    // (Allow steps that don't fully pay for themselves, as long as they reduce backup)
    const fuelSaved = Math.max(0, prevBackupMWh - result.backupMWh);
    if (fuelSaved === 0) {
      console.log(`[${varName}] No fuel saved at ${nextVal.toFixed(2)}, stopping`);
      break;
    }

    val = nextVal;
    prevBackupMWh = result.backupMWh;
  }
  console.log(`[${varName}] Best: ${bestVal.toFixed(2)}, LCOE=${bestLcoe.toFixed(1)}`);

  current[varName] = bestVal;
}

/** Calculate marginal CAPEX for incrementing a variable (uses CRF for annualization). */
function calculateMarginalCapex(
  varName: OptVar,
  currentVal: number,
  nextVal: number,
  costParams: CostParams,
): number {
  const delta = nextVal - currentVal;
  const i = costParams.discountRate;
  const n = costParams.amortizationYears;
  const crf = i > 0 ? (i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1) : 1 / n;

  switch (varName) {
    case 'solarScale':
      return delta * costParams.installedSolarMW * costParams.solarCostPerKW * crf * costParams.amortizationYears * 1000;
    case 'windScale':
      return delta * costParams.installedWindMW * costParams.windCostPerKW * crf * costParams.amortizationYears * 1000;
    case 'batteryCapacityMWh':
      return delta * costParams.batteryCostPerKWh * crf * costParams.amortizationYears * 1000;
    case 'batteryPowerMW':
      return delta * costParams.batteryPowerCostPerKW * crf * costParams.amortizationYears * 1000;
  }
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
      stats.totalUnmetMWh, stats.totalRenewableDemandMWh,
      pre.length,
    );
    return { backupPowerMW: 0, cost: breakdown.totalCost, lcoe: breakdown.lcoe, breakdown, stats };
  }

  // Compare two options: use backup vs accept unmet demand, choose lower LCOE

  // Option 1: Use zero backup, accept unmet demand
  fp.backupPowerMW = 0;
  const noBackupStats = simulateFast(pre, fp);
  const noBackupBreakdown = computeTotalCost(
    { ...simParams, backupPowerMW: 0 }, costParams,
    noBackupStats.totalBackupMWh, noBackupStats.totalCurtailedMWh,
    noBackupStats.totalUnmetMWh, noBackupStats.totalRenewableDemandMWh,
    pre.length,
  );

  // Option 2: Derive minimum backup to cover peak gap
  fp.backupPowerMW = 1e9;
  const probeStats = simulateFast(pre, fp);
  const derivedBackup = Math.min(Math.ceil(probeStats.maxBackupGenMW), backupCap);

  fp.backupPowerMW = derivedBackup;
  const withBackupStats = derivedBackup < probeStats.maxBackupGenMW
    ? simulateFast(pre, fp)
    : probeStats;
  const withBackupBreakdown = computeTotalCost(
    { ...simParams, backupPowerMW: derivedBackup }, costParams,
    withBackupStats.totalBackupMWh, withBackupStats.totalCurtailedMWh,
    withBackupStats.totalUnmetMWh, withBackupStats.totalRenewableDemandMWh,
    pre.length,
  );

  // Demand must be met - reject configurations with unmet demand unless backup fuel is absurdly expensive
  const noBackupMeetsDemand = noBackupStats.totalUnmetMWh === 0;
  const withBackupMeetsDemand = withBackupStats.totalUnmetMWh === 0;
  const bothFinite = isFinite(noBackupBreakdown.lcoe) && isFinite(withBackupBreakdown.lcoe);

  // Only skip backup when fuel is absurdly expensive (LCOE >10× higher than accepting unmet demand)
  const backupAbsurdlyExpensive = bothFinite && withBackupBreakdown.lcoe > noBackupBreakdown.lcoe * 10;

  // Priority: meet demand, unless backup fuel makes it absurdly expensive
  if (withBackupMeetsDemand && !backupAbsurdlyExpensive) {
    // Backup meets demand and is not absurdly expensive - use it
    return { backupPowerMW: derivedBackup, cost: withBackupBreakdown.totalCost, lcoe: withBackupBreakdown.lcoe, breakdown: withBackupBreakdown, stats: withBackupStats };
  } else if (noBackupMeetsDemand) {
    // No backup needed or backup is absurdly expensive - use no backup
    return { backupPowerMW: 0, cost: noBackupBreakdown.totalCost, lcoe: noBackupBreakdown.lcoe, breakdown: noBackupBreakdown, stats: noBackupStats };
  } else {
    // Failure: neither option meets demand - choose lower LCOE (closer to meeting demand)
    const chooseNoBackup = noBackupBreakdown.lcoe < withBackupBreakdown.lcoe ||
      (noBackupBreakdown.lcoe === withBackupBreakdown.lcoe && noBackupBreakdown.totalCost <= withBackupBreakdown.totalCost);
    return chooseNoBackup
      ? { backupPowerMW: 0, cost: noBackupBreakdown.totalCost, lcoe: noBackupBreakdown.lcoe, breakdown: noBackupBreakdown, stats: noBackupStats }
      : { backupPowerMW: derivedBackup, cost: withBackupBreakdown.totalCost, lcoe: withBackupBreakdown.lcoe, breakdown: withBackupBreakdown, stats: withBackupStats };
  }
}

export function optimize(config: OptimizeConfig): OptimizeResult {
  const { costParams, bounds, baseSimParams, data, hydroFilling, historicalMinMWh, onProgress } = config;
  const backupCap = bounds.backupPowerMW[1];

  // Preprocess data once — avoids repeated date filtering, generation key
  // iteration, and object allocation on every evaluate() call.
  const pre = preprocessForOptimizer(data, baseSimParams, hydroFilling, historicalMinMWh);

  function evaluate(values: Record<OptVar, number>): SweepEvalResult {
    const r = deriveBackupAndCostFast(values, pre, baseSimParams, costParams, backupCap);
    return { lcoe: r.lcoe, backupMWh: r.stats.totalBackupMWh };
  }

  // Interleaved greedy search: try one step in each variable round-robin
  // until no variable improves. This handles coupled variables naturally.
  const current: Record<OptVar, number> = {
    windScale: bounds.windScale[0],
    solarScale: bounds.solarScale[0],
    batteryPowerMW: bounds.batteryPowerMW[0],
    batteryCapacityMWh: bounds.batteryCapacityMWh[0],
  };

  // Establish baseline: the "do nothing except backup" solution
  const baselineEval = deriveBackupAndCostFast(current, pre, baseSimParams, costParams, backupCap);
  const baselineLcoe = baselineEval.lcoe;
  const baselineUnmetPct = baselineEval.stats.totalUnmetMWh / Math.max(1, baselineEval.stats.totalRenewableDemandMWh);

  // Only enforce baseline constraint if baseline is reasonable (meets demand and uses non-absurd fuel cost)
  // If baseline fails to meet demand or uses absurdly expensive fuel, just minimize LCOE
  const backupFuelAbsurd = costParams.backupCostPerMWh > 10000; // >10k EUR/MWh is absurd
  const baselineUnreliable = baselineUnmetPct > 0.5; // >50% unmet is unreliable
  const enforceBaselineConstraint = !backupFuelAbsurd && !baselineUnreliable && isFinite(baselineLcoe);

  let bestLcoe = baselineLcoe;
  const vars: OptVar[] = ['windScale', 'solarScale', 'batteryPowerMW', 'batteryCapacityMWh'];
  const simYears = Math.max(1, pre.length / 8760);

  for (let iteration = 0; iteration < 1000; iteration++) {
    let anyProgress = false;
    const prevResult = evaluate(current);

    // Try ONE step in each variable (round-robin)
    for (const varName of vars) {
      const originalVal = current[varName];
      // For zero-start variables, use seed as first step
      const nextVal = originalVal > 0 ? originalVal * GROWTH_RATE : (SEED[varName] ?? 1);

      // Try next value
      current[varName] = nextVal;
      const result = evaluate(current);

      // Keep if: (1) LCOE improves, OR (2) fuel savings justify CAPEX
      // BUT: if baseline is reasonable, never accept a configuration worse than baseline
      const lcoeImproves = result.lcoe < bestLcoe;
      const betterThanBaseline = result.lcoe <= baselineLcoe;
      const fuelSaved = Math.max(0, prevResult.backupMWh - result.backupMWh);
      const marginalCapex = calculateMarginalCapex(varName, originalVal, nextVal, costParams);
      const marginalFuelSavings = fuelSaved * costParams.backupCostPerMWh * costParams.amortizationYears / simYears;
      const economicallyJustified = marginalFuelSavings > marginalCapex;

      const acceptable = enforceBaselineConstraint
        ? (betterThanBaseline && (lcoeImproves || economicallyJustified))
        : (lcoeImproves || economicallyJustified);

      if (acceptable) {
        if (lcoeImproves) bestLcoe = result.lcoe;
        anyProgress = true;
        // Keep this change and continue with other variables
      } else {
        current[varName] = originalVal; // revert this variable
      }

      // Stop if hit physical ceiling
      if (result.backupMWh === 0) break;
    }

    if (!anyProgress) break;

    if (iteration % 10 === 0) {
      onProgress?.(iteration, 1000, bestLcoe, current);
    }
  }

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
