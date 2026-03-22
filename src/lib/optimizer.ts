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
  _totalUnmetMWh = 0,  // Kept for API compatibility; unmet demand is penalized via UNMET_PENALTY_PER_MWH
  totalDemandMWh = 0,  // Total system demand (for LCOE denominator fallback)
  simHours = 8760,
  totalExportedMWh = 0,
  lcoeDenominatorMWh = 0,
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
  // Revenue only from exported energy (capped by interconnection capacity), not all curtailed
  const exportRevenue = (totalExportedMWh > 0 ? totalExportedMWh : totalCurtailedMWh) * costParams.exportPricePerMWh * annualFactor;
  // Capacity payment revenue for gas turbine availability (annualized)
  const capacityRevenue = params.backupPowerMW * costParams.capacityPaymentPerKWYear * 1000 * costParams.amortizationYears;
  const totalCost = solarCapex + windCapex + solarOpex + windOpex + batteryCapex + batteryPowerCapex + batteryOpex + backupCapex + backupOpex - exportRevenue - capacityRevenue;
  // LCOE: total lifetime cost / total replaced energy (or total demand if nothing replaced)
  const effectiveDenominatorMWh = lcoeDenominatorMWh > 0 ? lcoeDenominatorMWh : totalDemandMWh;
  const annualReplacedMWh = effectiveDenominatorMWh / simYears;
  const lifetimeReplacedMWh = annualReplacedMWh * costParams.amortizationYears;
  const lcoe = lifetimeReplacedMWh > 0 ? totalCost / lifetimeReplacedMWh : (totalCost > 0 ? Infinity : 0);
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
    solarCapexUpfront: Math.max(0, params.solarScale - 1) * costParams.installedSolarMW * costParams.solarCostPerKW * 1000,
    windCapexUpfront: Math.max(0, params.windScale - 1) * costParams.installedWindMW * costParams.windCostPerKW * 1000,
    batteryCapexUpfront: newBatteryMWh * costParams.batteryCostPerKWh * 1000,
    batteryPowerCapexUpfront: params.batteryPowerMW * costParams.batteryPowerCostPerKW * 1000,
    backupCapexUpfront: params.backupPowerMW * costParams.backupCapexPerKW * 1000,
  };
}

// Optimizer searches over renewables + battery + backup.
type OptVar = 'windScale' | 'solarScale' | 'batteryPowerMW' | 'batteryCapacityMWh' | 'backupPowerMW';
const MAX_SWEEP_STEPS = 200;  // safety cap per variable per sweep
const GROWTH_RATE = 1.1;      // 10% geometric growth per step

// Starting seeds for zero-start variables (geometric growth needs a non-zero base)
const SEED: Partial<Record<OptVar, number>> = {
  batteryCapacityMWh: 1500,
  batteryPowerMW: 500,
  backupPowerMW: 1000,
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
  _costParams: CostParams,
  _simHours: number,
): void {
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


// Large penalty per MWh of unmet demand — ensures optimizer rejects configs with gaps
const UNMET_PENALTY_PER_MWH = 1e6;

/** Evaluate a configuration: simulate and compute cost. Unmet demand gets a massive LCOE penalty. */
function evaluateConfig(
  values: Record<OptVar, number>,
  pre: PreprocessedData,
  baseSimParams: SimulatorParams,
  costParams: CostParams,
): { cost: number; lcoe: number; breakdown: CostBreakdown; stats: SimStats } {
  const fp: FastSimParams = {
    windScale: values.windScale,
    solarScale: values.solarScale,
    batteryPowerMW: values.batteryPowerMW,
    batteryCapacityMWh: values.batteryCapacityMWh,
    backupPowerMW: values.backupPowerMW,
  };

  const simParams: SimulatorParams = {
    ...baseSimParams,
    ...fp,
  };

  const stats = simulateFast(pre, fp);
  const breakdown = computeTotalCost(
    simParams, costParams,
    stats.totalBackupMWh, stats.totalCurtailedMWh,
    stats.totalUnmetMWh, stats.totalDemandMWh,
    pre.length, stats.totalExportedMWh,
    pre.totalReplacedSourcesMWh,
  );

  // Hard constraint: penalize unmet demand heavily so optimizer avoids it
  const penalty = stats.totalUnmetMWh > 0 ? stats.totalUnmetMWh * UNMET_PENALTY_PER_MWH : 0;
  const penalizedLcoe = breakdown.lcoe + penalty;

  return { cost: breakdown.totalCost, lcoe: penalizedLcoe, breakdown, stats };
}

export function optimize(config: OptimizeConfig): OptimizeResult {
  const { costParams, bounds, baseSimParams, data, hydroFilling, historicalMinMWh, onProgress } = config;

  // Preprocess data once — avoids repeated date filtering, generation key
  // iteration, and object allocation on every evaluate() call.
  const pre = preprocessForOptimizer(data, baseSimParams, hydroFilling, historicalMinMWh);

  function evaluate(values: Record<OptVar, number>): SweepEvalResult {
    const r = evaluateConfig(values, pre, baseSimParams, costParams);
    return { lcoe: r.lcoe, backupMWh: r.stats.totalBackupMWh };
  }

  // Seed backup at peak power needed: probe with unlimited backup to find
  // maxBackupGenMW, then let the optimizer shrink it as renewables/battery grow.
  const probeValues: Record<OptVar, number> = {
    windScale: bounds.windScale[0],
    solarScale: bounds.solarScale[0],
    batteryPowerMW: bounds.batteryPowerMW[0],
    batteryCapacityMWh: bounds.batteryCapacityMWh[0],
    backupPowerMW: 1e9, // unlimited backup for probing
  };
  const probeResult = evaluateConfig(probeValues, pre, baseSimParams, costParams);
  const peakBackupNeeded = Math.ceil(probeResult.stats.maxBackupGenMW);
  // Clamp to bounds
  const seedBackup = Math.min(
    Math.max(peakBackupNeeded, bounds.backupPowerMW[0]),
    bounds.backupPowerMW[1],
  );

  const current: Record<OptVar, number> = {
    windScale: bounds.windScale[0],
    solarScale: bounds.solarScale[0],
    batteryPowerMW: bounds.batteryPowerMW[0],
    batteryCapacityMWh: bounds.batteryCapacityMWh[0],
    backupPowerMW: seedBackup,
  };

  let bestLcoe = evaluate(current).lcoe;
  // Order: grow renewables+battery first, then adjust backup — this lets the optimizer
  // build up renewables before trying to shrink backup (which needs renewable headroom).
  const vars: OptVar[] = ['windScale', 'solarScale', 'batteryPowerMW', 'batteryCapacityMWh', 'backupPowerMW'];

  // Try growing a variable, with battery coupling for zero-start.
  // Returns the next value and any coupled battery variable info.
  function growVar(varName: OptVar, cur: Record<OptVar, number>): {
    nextVal: number;
    coupled: { varName: OptVar; original: number } | null;
  } {
    const originalVal = cur[varName];
    const nextVal = originalVal > 0 ? originalVal * GROWTH_RATE : (SEED[varName] ?? 1);
    let coupled: { varName: OptVar; original: number } | null = null;

    if (originalVal === 0) {
      if (varName === 'batteryPowerMW' && cur.batteryCapacityMWh === 0) {
        coupled = { varName: 'batteryCapacityMWh', original: 0 };
        cur.batteryCapacityMWh = SEED.batteryCapacityMWh!;
      } else if (varName === 'batteryCapacityMWh' && cur.batteryPowerMW === 0) {
        coupled = { varName: 'batteryPowerMW', original: 0 };
        cur.batteryPowerMW = SEED.batteryPowerMW!;
      }
    }

    return { nextVal, coupled };
  }

  // Round-robin greedy search: try growing and shrinking each variable,
  // keep if LCOE improves, repeat until no variable helps.
  // When no single variable improves, speculatively grow each stalled
  // variable and try others from that state (escapes coupled local optima).
  for (let iteration = 0; iteration < 1000; iteration++) {
    let anyProgress = false;

    for (const varName of vars) {
      const originalVal = current[varName];
      const lo = varName === 'windScale' || varName === 'solarScale'
        ? bounds[varName][0] : 0;
      const hi = bounds[varName][1];
      if (lo >= hi) continue; // fixed bound — don't touch this variable

      // Try growing
      const { nextVal, coupled } = growVar(varName, current);
      current[varName] = nextVal;
      let result = evaluate(current);

      if (result.lcoe < bestLcoe) {
        bestLcoe = result.lcoe;
        anyProgress = true;
      } else {
        current[varName] = originalVal; // revert grow
        if (coupled) current[coupled.varName] = coupled.original;

        // Try shrinking (if above lower bound)
        if (originalVal > lo) {
          const shrunkVal = originalVal / GROWTH_RATE;
          const newVal = shrunkVal <= lo * 1.01 ? lo : shrunkVal;
          current[varName] = newVal;
          result = evaluate(current);

          if (result.lcoe < bestLcoe) {
            bestLcoe = result.lcoe;
            anyProgress = true;
          } else {
            current[varName] = originalVal; // revert shrink
          }
        }
      }
    }

    if (!anyProgress) {
      // Speculative phase: for each variable, tentatively change it (grow OR shrink)
      // and try growing other variables from that new state. Escapes plateaus where
      // e.g. solar alone doesn't help but solar + battery does, or where backup
      // can't shrink alone but can shrink if renewables grow simultaneously.
      let specProgress = false;

      for (const leadVar of vars) {
        const lo = leadVar === 'windScale' || leadVar === 'solarScale'
          ? bounds[leadVar][0] : 0;
        const hi = bounds[leadVar][1];
        if (lo >= hi) continue; // fixed bound — skip as lead

        // Try both growing and shrinking the lead variable (including aggressive shrinks)
        const leadMoves: number[] = [];
        const { nextVal: leadGrow } = growVar(leadVar, { ...current });
        leadMoves.push(leadGrow);
        if (current[leadVar] > lo) {
          // Small shrink (10%)
          const shrunk = current[leadVar] / GROWTH_RATE;
          leadMoves.push(shrunk <= lo * 1.01 ? lo : shrunk);
          // Aggressive shrink (50%) — helps escape when current value is far from optimal
          const halfVal = current[leadVar] / 2;
          if (halfVal > lo * 1.01 && halfVal < shrunk * 0.95) {
            leadMoves.push(halfVal);
          }
        }

        for (const leadVal of leadMoves) {
          const savedState = { ...current };
          current[leadVar] = leadVal;

          // Try growing other variables from the speculative state.
          // Allow multiple growth steps per follower to compensate for large lead changes.
          let comboImproved = false;
          for (const follower of vars) {
            if (follower === leadVar) continue;
            const followerLo = follower === 'windScale' || follower === 'solarScale'
              ? bounds[follower][0] : 0;
            if (followerLo >= bounds[follower][1]) continue; // fixed bound
            for (let step = 0; step < 20; step++) {
              const followerOriginal = current[follower];
              const { nextVal: followerNext, coupled: followerCoupled } = growVar(follower, current);
              current[follower] = followerNext;

              const result = evaluate(current);
              if (result.lcoe < bestLcoe) {
                bestLcoe = result.lcoe;
                comboImproved = true;
              } else {
                current[follower] = followerOriginal;
                if (followerCoupled) current[followerCoupled.varName] = followerCoupled.original;
                break; // This follower can't improve further
              }
            }
          }

          if (comboImproved) {
            specProgress = true;
            break; // Found a productive speculative branch, return to main loop
          } else {
            // Revert speculative lead variable
            Object.assign(current, savedState);
          }
        }

        if (specProgress) break;
      }

      if (!specProgress) break; // Truly stuck
    }

    if (iteration % 10 === 0) {
      onProgress?.(iteration, 1000, bestLcoe, current);
    }
  }

  // Post-convergence restart: try starting from current renewables but zero backup.
  // The initial seed starts backup at peak power, which can trap the optimizer
  // in a high-backup local minimum when backup CAPEX is extreme. By keeping
  // the already-optimized renewables/battery and dropping backup, the optimizer
  // only needs to grow renewables to compensate (not start from scratch).
  {
    const altStart: Record<OptVar, number> = {
      windScale: current.windScale,
      solarScale: current.solarScale,
      batteryPowerMW: current.batteryPowerMW,
      batteryCapacityMWh: current.batteryCapacityMWh,
      backupPowerMW: 0, // Drop backup, keep current renewables
    };
    let altLcoe = evaluate(altStart).lcoe;

    // Quick greedy convergence: only grow renewables+battery (no backup).
    // If we allow backup to grow here, the unmet penalty can re-introduce
    // backup even when its CAPEX is extreme.
    const renewableVars: OptVar[] = ['windScale', 'solarScale', 'batteryPowerMW', 'batteryCapacityMWh'];
    for (let iter = 0; iter < 500; iter++) {
      let progress = false;
      for (const v of renewableVars) {
        const orig = altStart[v];
        const vLo = v === 'windScale' || v === 'solarScale' ? bounds[v][0] : 0;
        if (vLo >= bounds[v][1]) continue; // fixed bound

        const { nextVal, coupled } = growVar(v, altStart);
        altStart[v] = nextVal;
        let r = evaluate(altStart);
        if (r.lcoe < altLcoe) {
          altLcoe = r.lcoe;
          progress = true;
        } else {
          altStart[v] = orig;
          if (coupled) altStart[coupled.varName] = coupled.original;
          if (orig > vLo) {
            const shrunk = orig / GROWTH_RATE;
            altStart[v] = shrunk <= vLo * 1.01 ? vLo : shrunk;
            r = evaluate(altStart);
            if (r.lcoe < altLcoe) {
              altLcoe = r.lcoe;
              progress = true;
            } else {
              altStart[v] = orig;
            }
          }
        }
      }
      if (!progress) break;
    }

    if (altLcoe < bestLcoe) {
      Object.assign(current, altStart);
      bestLcoe = altLcoe;
    }
  }

  const final = evaluateConfig(current, pre, baseSimParams, costParams);

  return {
    windScale: Math.round(current.windScale * 10) / 10,
    solarScale: Math.round(current.solarScale * 10) / 10,
    batteryPowerMW: Math.round(current.batteryPowerMW),
    batteryCapacityMWh: Math.round(current.batteryCapacityMWh),
    backupPowerMW: Math.round(current.backupPowerMW),
    totalCost: final.breakdown.totalCost,
    breakdown: final.breakdown,
  };
}
