import { GENERATION_KEYS } from '../types';
import type { HourlyRecord, GenerationKey, HydroFillingRecord } from '../types';
import type { SimulatorParams } from '../types/simulator';

const COAL_KEYS = new Set<GenerationKey>(['fossil_lignite', 'fossil_hard_coal', 'fossil_coal_gas']);
const GAS_KEYS = new Set<GenerationKey>(['fossil_gas']);
const NUCLEAR_KEYS = new Set<GenerationKey>(['nuclear']);
const WIND_KEYS = new Set<GenerationKey>(['wind_onshore', 'wind_offshore']);
const SOLAR_KEYS = new Set<GenerationKey>(['solar']);

const BATTERY_EFFICIENCY = 0.9;
const HYDRO_DISPATCHABLE_KEYS = new Set<GenerationKey>(['hydro_reservoir', 'hydro_pumped']);
const LOOKAHEAD_HOURS = 72; // 3-day weather forecast horizon

export interface SimHour {
  t: string;
  demand: number;
  generation: Record<GenerationKey, number>;
  batteryDischarge: number;
  batteryChargeIn: number;
  batterySOC: number;
  hydroDispatch: number;
  hydroSaved: number;
  hydroPumpedIn: number;
  hydroSOC: number;
  backupGen: number;
  curtailed: number;
  exported: number;
  unmetDemand: number;
}

export interface SimStats {
  totalDemandMWh: number;
  totalRenewableDemandMWh: number;  // Demand gap our renewable system needs to fill (excludes non-replaced sources)
  totalUnmetMWh: number;
  totalCurtailedMWh: number;
  hoursWithUnmet: number;
  maxUnmetMW: number;
  maxUnmetTimestamp: string;
  totalExportedMWh: number;
  totalBackupMWh: number;
  hoursWithBackup: number;
  maxBackupGenMW: number;
  maxBackupTimestamp: string;
  totalHydroSavedMWh: number;
  totalHydroPumpedMWh: number;
  finalHydroSocPct: number;
  finalBatterySocPct: number;
  totalReplacedSourcesMWh: number;
}

export interface HydroDefaults {
  minFillingGWh: number;
  maxFillingGWh: number;
}

export function deriveHydroDefaults(hydroFilling: HydroFillingRecord[]): HydroDefaults | null {
  if (hydroFilling.length === 0) return null;
  const values = hydroFilling.map((f) => f.fillingMWh);
  return {
    minFillingGWh: Math.round(Math.min(...values) / 1000),
    maxFillingGWh: Math.round(Math.max(...values) / 1000),
  };
}

function getInitialHydroSoc(
  simStart: string,
  params: SimulatorParams,
  hydroFilling?: HydroFillingRecord[],
  historicalMinMWh = 0,
): number {
  const hydroCapMWh = params.hydroCapacityGWh * 1000;

  // Manual override
  if (params.hydroInitialSocPct !== null) {
    return hydroCapMWh * (params.hydroInitialSocPct / 100);
  }

  // Try to find filling data for the simulation start week
  if (hydroFilling && hydroFilling.length > 0) {
    const simStartTime = new Date(simStart).getTime();

    // Find the record whose week contains the sim start
    const record = hydroFilling.find((f) => {
      const ws = new Date(f.weekStart).getTime();
      const we = new Date(f.weekEnd).getTime();
      return simStartTime >= ws && simStartTime < we;
    });
    if (record) return Math.max(0, record.fillingMWh - historicalMinMWh);

    // Fallback: closest prior record
    const prior = hydroFilling
      .filter((f) => new Date(f.weekStart).getTime() <= simStartTime)
      .pop();
    if (prior) return Math.max(0, prior.fillingMWh - historicalMinMWh);

    // Fallback: first record
    return Math.max(0, hydroFilling[0]!.fillingMWh - historicalMinMWh);
  }

  // No filling data: 50%
  return hydroCapMWh * 0.5;
}

export function simulate(
  data: HourlyRecord[],
  params: SimulatorParams,
  hydroFilling?: HydroFillingRecord[],
  historicalMinMWh = 0,
): { hours: SimHour[]; stats: SimStats } {
  // Date range slicing
  let simData = data;
  if (params.simStartDate || params.simEndDate) {
    simData = data.filter((h) => {
      const date = h.t.slice(0, 10);
      if (params.simStartDate && date < params.simStartDate) return false;
      if (params.simEndDate && date > params.simEndDate) return false;
      return true;
    });
  }

  const hydroCapMWh = params.hydroCapacityGWh * 1000;
  let batterySOC = params.batteryInitialSocPct !== null
    ? params.batteryCapacityMWh * (params.batteryInitialSocPct / 100)
    : params.batteryCapacityMWh;
  let hydroSOC = getInitialHydroSoc(simData[0]?.t ?? '', params, hydroFilling, historicalMinMWh);
  // Clamp to capacity
  hydroSOC = Math.min(hydroSOC, hydroCapMWh);

  let totalDemandMWh = 0;
  let totalRenewableDemandMWh = 0;
  let totalUnmetMWh = 0;
  let totalCurtailedMWh = 0;
  let totalExportedMWh = 0;
  let hoursWithUnmet = 0;
  let maxUnmetMW = 0;
  let maxUnmetTimestamp = '';
  let totalBackupMWh = 0;
  let hoursWithBackup = 0;
  let maxBackupGenMW = 0;
  let maxBackupTimestamp = '';
  let totalHydroSavedMWh = 0;
  let totalHydroPumpedMWh = 0;
  let totalReplacedSourcesMWh = 0;

  // --- Pass 1: Pre-compute generation and raw gaps ---
  const precomputed = simData.map((hour) => {
    const demand = hour.demand ?? 0;
    const generation = {} as Record<GenerationKey, number>;
    let totalGen = 0;
    let hydroDispatchableGen = 0;

    // First pass: compute all non-import generation
    let domesticGen = 0;
    for (const key of GENERATION_KEYS) {
      if (key === 'other') continue;
      let value = hour[key] ?? 0;
      if (params.replaceCoal && COAL_KEYS.has(key)) value = 0;
      if (params.replaceGas && GAS_KEYS.has(key)) value = 0;
      if (params.replaceNuclear && NUCLEAR_KEYS.has(key)) value = 0;
      if (WIND_KEYS.has(key)) value *= params.windScale;
      if (SOLAR_KEYS.has(key)) value *= params.solarScale;
      generation[key] = value;
      domesticGen += value;
      if (HYDRO_DISPATCHABLE_KEYS.has(key)) hydroDispatchableGen += value;
    }

    // Historical import: use hour.other when explicitly set (synthetic/test data),
    // otherwise compute as demand-generation gap (real ENTSO-E data where other=null).
    let origDomGen = 0;
    for (const key of GENERATION_KEYS) {
      if (key !== 'other') origDomGen += (hour[key] ?? 0);
    }
    const historicalImportAmount = hour.other != null
      ? Math.max(0, hour.other)
      : Math.max(0, demand - origDomGen);

    // When replacing import: zero out import so domestic gen must cover everything.
    // When NOT replacing import: keep historical import fixed as free generation.
    // This ensures backup only needs to cover the replaced sources, not historical imports.
    const historicalImport = params.replaceImport ? 0 : historicalImportAmount;
    generation['other'] = historicalImport;
    totalGen = domesticGen + historicalImport;

    // Compute replacedGen: sum of historical generation from zeroed-out sources.
    let replacedGen = 0;
    if (params.replaceImport) {
      replacedGen += historicalImportAmount;
    }
    for (const key of GENERATION_KEYS) {
      if (key === 'other') continue;
      if (params.replaceCoal && COAL_KEYS.has(key)) replacedGen += (hour[key] ?? 0);
      if (params.replaceGas && GAS_KEYS.has(key)) replacedGen += (hour[key] ?? 0);
      if (params.replaceNuclear && NUCLEAR_KEYS.has(key)) replacedGen += (hour[key] ?? 0);
    }

    return { t: hour.t, demand, generation, totalGen, hydroDispatchableGen, replacedGen };
  });

  // Look-ahead: simulate 72h forward with all dispatchable resources.
  function lookAhead72hRegular(idx: number, batSOC: number, hydSOC: number): {
    backupUsed: boolean;
    unmetMWh: number;
  } {
    let s = batSOC;
    let h = hydSOC;
    let backupUsed = false;
    let unmetMWh = 0;
    const endIdx = Math.min(idx + LOOKAHEAD_HOURS, precomputed.length);
    for (let j = idx; j < endIdx; j++) {
      const p = precomputed[j]!;
      const hydroGen = hydroCapMWh > 0 ? p.hydroDispatchableGen : 0;
      const hRoom = hydroCapMWh > 0 ? hydroCapMWh - h : 0;
      const sv = hydroCapMWh > 0 ? Math.min(hydroGen, hRoom) : 0;
      h += sv;

      let g = p.demand - (p.totalGen - sv);
      if (g > 0) {
        const bd = Math.min(g, params.batteryPowerMW, s);
        s -= bd; g -= bd;
        if (hydroCapMWh > 0 && h > 0) {
          const hd = Math.min(g, params.hydroPowerMW, h);
          h -= hd; g -= hd;
        }
        if (g > 0) {
          const bg = Math.min(g, params.backupPowerMW);
          g -= bg;
          if (bg > 0) backupUsed = true;
        }
        if (g > 0) unmetMWh += g;
      } else {
        const excess = -g;
        const room = params.batteryCapacityMWh - s;
        const charge = Math.min(excess, params.batteryPowerMW, room / BATTERY_EFFICIENCY);
        s += charge * BATTERY_EFFICIENCY;
      }
    }
    return { backupUsed, unmetMWh };
  }

  // --- Look-ahead: simulate battery SOC forward to check if it can handle the window ---
  function canBatteryCoverLookAhead(idx: number, currentBatterySOC: number): boolean {
    const endIdx = Math.min(idx + LOOKAHEAD_HOURS, precomputed.length);
    let soc = currentBatterySOC;
    for (let j = idx; j < endIdx; j++) {
      const p = precomputed[j]!;
      const hydroGen = hydroCapMWh > 0 ? p.hydroDispatchableGen : 0;
      const gap = p.demand - (p.totalGen - hydroGen);
      if (gap > 0) {
        soc -= Math.min(gap, params.batteryPowerMW);
      } else {
        soc += (-gap) * BATTERY_EFFICIENCY;
        if (soc > params.batteryCapacityMWh) soc = params.batteryCapacityMWh;
      }
      if (soc < 0) return false;
    }
    return true;
  }

  // --- Pass 2: Dispatch with look-ahead ---
  const hours = precomputed.map((pre, idx) => {
    // Clone generation and strip dispatchable hydro — it goes through storage
    const generation = { ...pre.generation };
    const { demand, hydroDispatchableGen } = pre;

    // Route dispatchable hydro into reservoir storage (100% efficient)
    // Only save hydro that isn't needed to meet current demand — no point removing
    // generation we'd have to immediately re-dispatch.
    const hydroDisplacementActive = hydroCapMWh > 0 && params.hydroPowerMW > 0;
    const hydroRoom = hydroDisplacementActive ? hydroCapMWh - hydroSOC : 0;
    const surplus = Math.max(0, pre.totalGen - demand); // how much gen exceeds demand
    const saved = hydroDisplacementActive ? Math.min(hydroDispatchableGen, hydroRoom, surplus) : 0;
    if (saved > 0) {
      hydroSOC += saved;
      totalHydroSavedMWh += saved;
      // Scale down hydro generation keys proportionally — unsaved portion is forced generation
      const scale = hydroDispatchableGen > 0 ? (hydroDispatchableGen - saved) / hydroDispatchableGen : 0;
      for (const key of HYDRO_DISPATCHABLE_KEYS) {
        generation[key] *= scale;
      }
    }

    // Gap excludes the saved hydro (it's in storage now) but includes forced hydro
    let gap = demand - (pre.totalGen - saved);
    const initialGap = Math.max(0, gap);  // Save initial gap for renewable demand tracking
    let batteryDischarge = 0;
    let batteryChargeIn = 0;
    let hydroDispatch = 0;
    let hydroPumpedIn = 0;
    let backupGen = 0;
    let backupForGap = 0;  // backup used to fill demand gap only (excludes battery charging)
    let curtailed = 0;
    let unmetDemand = 0;

    if (gap > 0) {
      const { backupUsed, unmetMWh } = lookAhead72hRegular(idx, batterySOC, hydroSOC);

      if (unmetMWh > 0) {
        // Actual gap ahead — preserve battery, hydro+backup cover current gap,
        // backup at full power charges battery.
        // 1. Hydro covers current gap
        if (hydroDisplacementActive && hydroSOC > 0) {
          const hd = Math.min(gap, params.hydroPowerMW, hydroSOC);
          hydroDispatch = hd;
          hydroSOC -= hd;
          gap -= hd;
        }
        // 2. Backup covers remaining gap
        if (gap > 0) {
          const bg = Math.min(gap, params.backupPowerMW);
          backupGen = bg;
          backupForGap = bg;
          gap -= bg;
        }
        // 3. Battery only as last resort
        if (gap > 0 && batterySOC > 0) {
          const bd = Math.min(gap, params.batteryPowerMW, batterySOC);
          batteryDischarge = bd;
          batterySOC -= bd;
          gap -= bd;
        }
        // 4. Spare hydro charges battery
        if (params.batteryCapacityMWh > 0 && batterySOC < params.batteryCapacityMWh) {
          if (hydroDisplacementActive && hydroSOC > 0) {
            const sparePower = params.hydroPowerMW - hydroDispatch;
            if (sparePower > 0) {
              const roomNow = params.batteryCapacityMWh - batterySOC;
              const chargeFromHydro = Math.min(sparePower, hydroSOC, params.batteryPowerMW, roomNow / BATTERY_EFFICIENCY);
              if (chargeFromHydro > 0) {
                hydroDispatch += chargeFromHydro;
                hydroSOC -= chargeFromHydro;
                batterySOC += chargeFromHydro * BATTERY_EFFICIENCY;
                batteryChargeIn += chargeFromHydro;
              }
            }
          }
          // 5. Spare backup charges battery at full power
          const spareBackup = params.backupPowerMW - backupForGap;
          if (spareBackup > 0) {
            const roomNow = params.batteryCapacityMWh - batterySOC;
            const chargeFromBackup = Math.min(spareBackup, params.batteryPowerMW, roomNow / BATTERY_EFFICIENCY);
            if (chargeFromBackup > 0) {
              backupGen += chargeFromBackup;
              batterySOC += chargeFromBackup * BATTERY_EFFICIENCY;
              batteryChargeIn += chargeFromBackup;
            }
          }
        }
      } else if (backupUsed) {
        // Backup used ahead (but no gap) — max out hydro, charge battery from
        // spare hydro. Battery covers gap normally. No backup for charging.
        // Hydro first
        if (hydroDisplacementActive && hydroSOC > 0) {
          const hd = Math.min(gap, params.hydroPowerMW, hydroSOC);
          hydroDispatch = hd;
          hydroSOC -= hd;
          gap -= hd;
        }
        // Battery covers remaining gap
        if (gap > 0 && batterySOC > 0) {
          const bd = Math.min(gap, params.batteryPowerMW, batterySOC);
          batteryDischarge = bd;
          batterySOC -= bd;
          gap -= bd;
        }
        // Backup only if hydro+battery can't cover
        if (gap > 0) {
          const bg = Math.min(gap, params.backupPowerMW);
          backupGen = bg;
          backupForGap = bg;
          gap -= bg;
        }
        // Spare hydro charges battery
        if (params.batteryCapacityMWh > 0 && batterySOC < params.batteryCapacityMWh) {
          if (hydroDisplacementActive && hydroSOC > 0) {
            const sparePower = params.hydroPowerMW - hydroDispatch;
            if (sparePower > 0) {
              const roomNow = params.batteryCapacityMWh - batterySOC;
              const chargeFromHydro = Math.min(sparePower, hydroSOC, params.batteryPowerMW, roomNow / BATTERY_EFFICIENCY);
              if (chargeFromHydro > 0) {
                hydroDispatch += chargeFromHydro;
                hydroSOC -= chargeFromHydro;
                batterySOC += chargeFromHydro * BATTERY_EFFICIENCY;
                batteryChargeIn += chargeFromHydro;
              }
            }
          }
        }
      } else {
        // Normal dispatch — no stress ahead
        const batteryCanCover = canBatteryCoverLookAhead(idx, batterySOC);

        if (batteryCanCover || !hydroDisplacementActive) {
          const bd = Math.min(gap, params.batteryPowerMW, batterySOC);
          batteryDischarge = bd;
          batterySOC -= bd;
          gap -= bd;

          if (gap > 0 && hydroDisplacementActive && hydroSOC > 0) {
            const hd = Math.min(gap, params.hydroPowerMW, hydroSOC);
            hydroDispatch = hd;
            hydroSOC -= hd;
            gap -= hd;
          }

          if (gap > 0) {
            const bg = Math.min(gap, params.backupPowerMW);
            backupGen = bg;
            backupForGap = bg;
            gap -= bg;
          }
        } else {
          // Battery can't cover 72h — use hydro first, then battery
          if (hydroSOC > 0) {
            const hd = Math.min(gap, params.hydroPowerMW, hydroSOC);
            hydroDispatch = hd;
            hydroSOC -= hd;
            gap -= hd;
          }

          if (gap > 0) {
            const bd = Math.min(gap, params.batteryPowerMW, batterySOC);
            batteryDischarge = bd;
            batterySOC -= bd;
            gap -= bd;
          }

          // Hydro-to-battery transfer
          if (batteryDischarge === 0 && hydroSOC > 0) {
            const sparePower = params.hydroPowerMW - hydroDispatch;
            if (sparePower > 0) {
              const batteryRoom = params.batteryCapacityMWh - batterySOC;
              const chargeRate = Math.min(sparePower, hydroSOC, batteryRoom / BATTERY_EFFICIENCY);
              if (chargeRate > 0) {
                hydroDispatch += chargeRate;
                hydroSOC -= chargeRate;
                batterySOC += chargeRate * BATTERY_EFFICIENCY;
                batteryChargeIn = chargeRate;
              }
            }
          }

          if (gap > 0) {
            const bg = Math.min(gap, params.backupPowerMW);
            backupGen = bg;
            backupForGap = bg;
            gap -= bg;
          }
        }
      }

      unmetDemand = Math.max(0, gap);
    } else if (gap <= 0 && params.batteryCapacityMWh > 0 && batterySOC < params.batteryCapacityMWh) {
      // Surplus hour — check if actual gap is coming. If so, start backup to pre-charge battery.
      const { unmetMWh: surplusUnmet } = lookAhead72hRegular(idx, batterySOC, hydroSOC);
      if (surplusUnmet > 0 && params.backupPowerMW > 0) {
        const roomNow = params.batteryCapacityMWh - batterySOC;
        const chargeFromBackup = Math.min(params.backupPowerMW, params.batteryPowerMW, roomNow / BATTERY_EFFICIENCY);
        if (chargeFromBackup > 0) {
          backupGen = chargeFromBackup;
          batterySOC += chargeFromBackup * BATTERY_EFFICIENCY;
          batteryChargeIn += chargeFromBackup;
        }
      }
    }

    if (gap <= 0) {
      // Excess: charge battery from renewables → pump hydro → curtail
      let excess = -gap;

      // Charge battery (account for any charging already done from backup)
      const batteryRoom = params.batteryCapacityMWh - batterySOC;
      const batteryCharge = Math.min(excess, batteryRoom / BATTERY_EFFICIENCY);
      if (batteryCharge > 0) {
        batterySOC += batteryCharge * BATTERY_EFFICIENCY;
        batteryChargeIn += batteryCharge;
        excess -= batteryCharge;
      }

      // Pump hydro (if enabled and hydro displacement is active)
      if (excess > 0 && hydroDisplacementActive && params.hydroPumpPowerMW > 0) {
        const hydroRoom = hydroCapMWh - hydroSOC;
        const pumpIn = Math.min(excess, params.hydroPumpPowerMW, hydroRoom / params.hydroPumpEfficiency);
        if (pumpIn > 0) {
          hydroSOC += pumpIn * params.hydroPumpEfficiency;
          hydroPumpedIn = pumpIn;
          totalHydroPumpedMWh += pumpIn;
          excess -= pumpIn;
        }
      }

      curtailed = excess;
    }

    // Split curtailed into exported (capped by interconnection) and truly wasted
    const exportCap = params.exportCapacityMW > 0 ? params.exportCapacityMW : Infinity;
    const exported = Math.min(curtailed, exportCap);

    totalDemandMWh += demand;
    totalRenewableDemandMWh += initialGap;  // Accumulate demand gap our renewable system is responsible for
    totalUnmetMWh += unmetDemand;
    totalCurtailedMWh += curtailed;
    totalExportedMWh += exported;
    totalBackupMWh += backupGen;
    totalReplacedSourcesMWh += pre.replacedGen;
    if (backupGen > 0) hoursWithBackup++;
    // Track peak based on gap-filling only (determines required backup capacity)
    if (backupForGap > maxBackupGenMW) { maxBackupGenMW = backupForGap; maxBackupTimestamp = pre.t; }
    if (unmetDemand > 0) hoursWithUnmet++;
    if (unmetDemand > maxUnmetMW) { maxUnmetMW = unmetDemand; maxUnmetTimestamp = pre.t; }

    return {
      t: pre.t, demand, generation,
      batteryDischarge, batteryChargeIn, batterySOC,
      hydroDispatch, hydroSaved: saved, hydroPumpedIn, hydroSOC,
      backupGen, curtailed, exported, unmetDemand,
    };
  });

  const finalHydroSocPct = hydroCapMWh > 0 ? (hydroSOC / hydroCapMWh) * 100 : 0;
  const finalBatterySocPct = params.batteryCapacityMWh > 0
    ? (batterySOC / params.batteryCapacityMWh) * 100
    : 0;

  return {
    hours,
    stats: {
      totalDemandMWh, totalRenewableDemandMWh, totalUnmetMWh, totalCurtailedMWh, totalExportedMWh, hoursWithUnmet, maxUnmetMW, maxUnmetTimestamp,
      totalBackupMWh, hoursWithBackup, maxBackupGenMW, maxBackupTimestamp, totalHydroSavedMWh, totalHydroPumpedMWh, finalHydroSocPct, finalBatterySocPct,
      totalReplacedSourcesMWh,
    },
  };
}

// ── Fast simulation path for optimizer ──────────────────────────────
// Preprocesses data once, then runs dispatch on numeric arrays without
// allocating per-hour objects. Only returns stats.

export interface PreprocessedData {
  demand: Float64Array;
  baseWindGen: Float64Array;
  baseSolarGen: Float64Array;
  baseOtherGen: Float64Array;       // all non-wind, non-solar domestic gen (excludes import)
  baseHydroDispatchable: Float64Array;
  baseImportGen: Float64Array;      // historical import per hour (0 if replaceImport=true)
  timestamps: string[];
  replaceImport: boolean;
  initialHydroSOC: number;
  batteryInitialSocPct: number | null;
  hydroCapMWh: number;
  hydroPowerMW: number;
  hydroPumpPowerMW: number;
  hydroPumpEfficiency: number;
  exportCapacityMW: number;
  length: number;
  totalReplacedSourcesMWh: number;
}

export function preprocessForOptimizer(
  data: HourlyRecord[],
  params: SimulatorParams,
  hydroFilling?: HydroFillingRecord[],
  historicalMinMWh = 0,
): PreprocessedData {
  // Date-range filter (done once)
  let simData = data;
  if (params.simStartDate || params.simEndDate) {
    simData = data.filter((h) => {
      const date = h.t.slice(0, 10);
      if (params.simStartDate && date < params.simStartDate) return false;
      if (params.simEndDate && date > params.simEndDate) return false;
      return true;
    });
  }

  const n = simData.length;
  const demand = new Float64Array(n);
  const baseWindGen = new Float64Array(n);
  const baseSolarGen = new Float64Array(n);
  const baseOtherGen = new Float64Array(n);
  const baseHydroDispatchable = new Float64Array(n);
  const baseImportGen = new Float64Array(n);
  const timestamps = new Array<string>(n);
  let totalReplacedSourcesMWh = 0;

  for (let i = 0; i < n; i++) {
    const hour = simData[i]!;
    demand[i] = hour.demand ?? 0;
    timestamps[i] = hour.t;

    let windGen = 0;
    let solarGen = 0;
    let otherGen = 0;
    let hydroDisp = 0;
    let replacedGen = 0;

    // Historical import: use hour.other when explicitly set (synthetic/test data),
    // otherwise compute as demand-generation gap (real ENTSO-E data where other=null).
    let origDomGen = 0;
    for (const key of GENERATION_KEYS) {
      if (key !== 'other') origDomGen += (hour[key] ?? 0);
    }
    const historicalImportAmount = hour.other != null
      ? Math.max(0, hour.other)
      : Math.max(0, (hour.demand ?? 0) - origDomGen);

    if (params.replaceImport) {
      replacedGen += historicalImportAmount;
    }

    for (const key of GENERATION_KEYS) {
      if (key === 'other') continue;
      let value = hour[key] ?? 0;
      if (params.replaceCoal && COAL_KEYS.has(key)) { replacedGen += value; value = 0; }
      if (params.replaceGas && GAS_KEYS.has(key)) { replacedGen += value; value = 0; }
      if (params.replaceNuclear && NUCLEAR_KEYS.has(key)) { replacedGen += value; value = 0; }

      if (WIND_KEYS.has(key)) windGen += value;
      else if (SOLAR_KEYS.has(key)) solarGen += value;
      else {
        otherGen += value;
        if (HYDRO_DISPATCHABLE_KEYS.has(key)) hydroDisp += value;
      }
    }

    totalReplacedSourcesMWh += replacedGen;
    baseWindGen[i] = windGen;
    baseSolarGen[i] = solarGen;
    baseOtherGen[i] = otherGen;
    baseHydroDispatchable[i] = hydroDisp;
    // Historical import: fixed free generation when not replacing import
    baseImportGen[i] = params.replaceImport ? 0 : historicalImportAmount;
  }

  const hydroCapMWh = params.hydroCapacityGWh * 1000;
  const initialHydroSOC = Math.min(
    getInitialHydroSoc(simData[0]?.t ?? '', params, hydroFilling, historicalMinMWh),
    hydroCapMWh,
  );

  return {
    demand, baseWindGen, baseSolarGen, baseOtherGen, baseHydroDispatchable, baseImportGen,
    timestamps, replaceImport: params.replaceImport, initialHydroSOC,
    batteryInitialSocPct: params.batteryInitialSocPct,
    hydroCapMWh, hydroPowerMW: params.hydroPowerMW,
    hydroPumpPowerMW: params.hydroPumpPowerMW,
    hydroPumpEfficiency: params.hydroPumpEfficiency,
    exportCapacityMW: params.exportCapacityMW,
    length: n,
    totalReplacedSourcesMWh,
  };
}

export interface FastSimParams {
  windScale: number;
  solarScale: number;
  batteryPowerMW: number;
  batteryCapacityMWh: number;
  backupPowerMW: number;
}

export function simulateFast(pre: PreprocessedData, fp: FastSimParams): SimStats {
  const n = pre.length;
  const { hydroCapMWh, hydroPowerMW, hydroPumpPowerMW, hydroPumpEfficiency, exportCapacityMW } = pre;
  const hydroActive = hydroCapMWh > 0 && hydroPowerMW > 0;

  let batterySOC = pre.batteryInitialSocPct !== null
    ? fp.batteryCapacityMWh * (pre.batteryInitialSocPct / 100)
    : fp.batteryCapacityMWh;
  let hydroSOC = pre.initialHydroSOC;

  // Pre-compute totalGen per hour (changes with windScale/solarScale)
  const totalGen = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const domesticGen = pre.baseOtherGen[i]! + pre.baseWindGen[i]! * fp.windScale + pre.baseSolarGen[i]! * fp.solarScale;
    // Historical import is fixed — cannot use more than was historically imported.
    // Battery/hydro/backup can dispatch to reduce actual import usage.
    totalGen[i] = domesticGen + pre.baseImportGen[i]!;
  }

  // Stats accumulators
  let totalDemandMWh = 0;
  let totalRenewableDemandMWh = 0;
  let totalUnmetMWh = 0;
  let totalCurtailedMWh = 0;
  let totalExportedMWh = 0;
  let hoursWithUnmet = 0;
  let maxUnmetMW = 0;
  let maxUnmetTimestamp = '';
  let totalBackupMWh = 0;
  let hoursWithBackup = 0;
  let maxBackupGenMW = 0;
  let maxBackupTimestamp = '';
  let totalHydroSavedMWh = 0;
  let totalHydroPumpedMWh = 0;

  // Look-ahead: simulate 72h forward with all dispatchable resources.
  // Returns whether backup is used and total unmet demand in the window.
  function lookAhead72h(idx: number, batSOC: number, hydSOC: number): {
    backupUsed: boolean;
    unmetMWh: number;
  } {
    let s = batSOC;
    let h = hydSOC;
    let backupUsed = false;
    let unmetMWh = 0;
    const endIdx = Math.min(idx + LOOKAHEAD_HOURS, n);
    for (let j = idx; j < endIdx; j++) {
      const hydroGen = hydroActive ? pre.baseHydroDispatchable[j]! : 0;
      const hRoom = hydroActive ? hydroCapMWh - h : 0;
      const sv = hydroActive ? Math.min(hydroGen, hRoom) : 0;
      h += sv;

      let g = pre.demand[j]! - (totalGen[j]! - sv);
      if (g > 0) {
        // Battery
        const bd = Math.min(g, fp.batteryPowerMW, s);
        s -= bd; g -= bd;
        // Hydro
        if (hydroActive && h > 0) {
          const hd = Math.min(g, hydroPowerMW, h);
          h -= hd; g -= hd;
        }
        // Backup
        if (g > 0) {
          const bg = Math.min(g, fp.backupPowerMW);
          g -= bg;
          if (bg > 0) backupUsed = true;
        }
        if (g > 0) unmetMWh += g;
      } else {
        // Excess charges battery
        const excess = -g;
        const room = fp.batteryCapacityMWh - s;
        const charge = Math.min(excess, fp.batteryPowerMW, room / BATTERY_EFFICIENCY);
        s += charge * BATTERY_EFFICIENCY;
      }
    }
    return { backupUsed, unmetMWh };
  }

  // Look-ahead helper: can battery alone cover 72h? (for hydro priority decision)
  function canBatteryCover(idx: number, soc: number): boolean {
    const endIdx = Math.min(idx + LOOKAHEAD_HOURS, n);
    let s = soc;
    for (let j = idx; j < endIdx; j++) {
      const hydroGen = hydroActive ? pre.baseHydroDispatchable[j]! : 0;
      const gap = pre.demand[j]! - (totalGen[j]! - hydroGen);
      if (gap > 0) {
        s -= Math.min(gap, fp.batteryPowerMW);
      } else {
        s += (-gap) * BATTERY_EFFICIENCY;
        if (s > fp.batteryCapacityMWh) s = fp.batteryCapacityMWh;
      }
      if (s < 0) return false;
    }
    return true;
  }

  const exportCap = exportCapacityMW > 0 ? exportCapacityMW : Infinity;

  // Dispatch loop
  for (let idx = 0; idx < n; idx++) {
    const demand = pre.demand[idx]!;
    const hydroDispGen = hydroActive ? pre.baseHydroDispatchable[idx]! : 0;

    // Hydro displacement: save to reservoir
    // Only save hydro that isn't needed to meet current demand — no point removing
    // generation we'd have to immediately re-dispatch.
    const hydroRoom = hydroActive ? hydroCapMWh - hydroSOC : 0;
    const surplus = Math.max(0, totalGen[idx]! - demand);
    const saved = hydroActive ? Math.min(hydroDispGen, hydroRoom, surplus) : 0;
    if (saved > 0) {
      hydroSOC += saved;
      totalHydroSavedMWh += saved;
    }

    let gap = demand - (totalGen[idx]! - saved);
    const initialGap = Math.max(0, gap);  // Save initial gap for renewable demand tracking
    let batteryDischarge = 0;
    let hydroDispatch = 0;
    let backupGen = 0;
    let backupForGap = 0;  // backup used to fill demand gap only (excludes battery charging)
    let unmetDemand = 0;

    if (gap > 0) {
      const { backupUsed, unmetMWh } = lookAhead72h(idx, batterySOC, hydroSOC);

      if (unmetMWh > 0) {
        // Actual gap ahead — preserve battery, hydro+backup cover current gap,
        // backup at full power charges battery.
        if (hydroActive && hydroSOC > 0) {
          const hd = Math.min(gap, hydroPowerMW, hydroSOC);
          hydroDispatch = hd;
          hydroSOC -= hd;
          gap -= hd;
        }
        if (gap > 0) {
          backupGen = Math.min(gap, fp.backupPowerMW);
          backupForGap = backupGen;
          gap -= backupGen;
        }
        // Battery only as last resort
        if (gap > 0 && batterySOC > 0) {
          const bd = Math.min(gap, fp.batteryPowerMW, batterySOC);
          batteryDischarge = bd;
          batterySOC -= bd;
          gap -= bd;
        }
        // Spare hydro charges battery
        if (fp.batteryCapacityMWh > 0 && batterySOC < fp.batteryCapacityMWh) {
          if (hydroActive && hydroSOC > 0) {
            const sparePower = hydroPowerMW - hydroDispatch;
            if (sparePower > 0) {
              const roomNow = fp.batteryCapacityMWh - batterySOC;
              const chargeFromHydro = Math.min(sparePower, hydroSOC, fp.batteryPowerMW, roomNow / BATTERY_EFFICIENCY);
              if (chargeFromHydro > 0) {
                hydroSOC -= chargeFromHydro;
                batterySOC += chargeFromHydro * BATTERY_EFFICIENCY;
              }
            }
          }
          // Spare backup charges battery at full power
          const spareBackup = fp.backupPowerMW - backupForGap;
          if (spareBackup > 0) {
            const roomNow = fp.batteryCapacityMWh - batterySOC;
            const chargeFromBackup = Math.min(spareBackup, fp.batteryPowerMW, roomNow / BATTERY_EFFICIENCY);
            if (chargeFromBackup > 0) {
              backupGen += chargeFromBackup;
              batterySOC += chargeFromBackup * BATTERY_EFFICIENCY;
            }
          }
        }
      } else if (backupUsed) {
        // Backup used ahead (but no gap) — max out hydro, charge battery from
        // spare hydro. Battery covers gap normally. No backup for charging.
        if (hydroActive && hydroSOC > 0) {
          const hd = Math.min(gap, hydroPowerMW, hydroSOC);
          hydroDispatch = hd;
          hydroSOC -= hd;
          gap -= hd;
        }
        if (gap > 0 && batterySOC > 0) {
          const bd = Math.min(gap, fp.batteryPowerMW, batterySOC);
          batteryDischarge = bd;
          batterySOC -= bd;
          gap -= bd;
        }
        if (gap > 0) {
          backupGen = Math.min(gap, fp.backupPowerMW);
          backupForGap = backupGen;
          gap -= backupGen;
        }
        // Spare hydro charges battery
        if (fp.batteryCapacityMWh > 0 && batterySOC < fp.batteryCapacityMWh) {
          if (hydroActive && hydroSOC > 0) {
            const sparePower = hydroPowerMW - hydroDispatch;
            if (sparePower > 0) {
              const roomNow = fp.batteryCapacityMWh - batterySOC;
              const chargeFromHydro = Math.min(sparePower, hydroSOC, fp.batteryPowerMW, roomNow / BATTERY_EFFICIENCY);
              if (chargeFromHydro > 0) {
                hydroSOC -= chargeFromHydro;
                batterySOC += chargeFromHydro * BATTERY_EFFICIENCY;
              }
            }
          }
        }
      } else {
        // Normal dispatch — no stress ahead
        const batteryCanCover = canBatteryCover(idx, batterySOC);

        if (batteryCanCover || !hydroActive) {
          const bd = Math.min(gap, fp.batteryPowerMW, batterySOC);
          batteryDischarge = bd;
          batterySOC -= bd;
          gap -= bd;

          if (gap > 0 && hydroActive && hydroSOC > 0) {
            const hd = Math.min(gap, hydroPowerMW, hydroSOC);
            hydroDispatch = hd;
            hydroSOC -= hd;
            gap -= hd;
          }

          if (gap > 0) {
            backupGen = Math.min(gap, fp.backupPowerMW);
            backupForGap = backupGen;
            gap -= backupGen;
          }
        } else {
          // Battery can't cover 72h — use hydro first, then battery
          if (hydroSOC > 0) {
            const hd = Math.min(gap, hydroPowerMW, hydroSOC);
            hydroDispatch = hd;
            hydroSOC -= hd;
            gap -= hd;
          }

          if (gap > 0) {
            const bd = Math.min(gap, fp.batteryPowerMW, batterySOC);
            batteryDischarge = bd;
            batterySOC -= bd;
            gap -= bd;
          }

          // Hydro-to-battery transfer
          if (batteryDischarge === 0 && hydroSOC > 0) {
            const sparePower = hydroPowerMW - hydroDispatch;
            if (sparePower > 0) {
              const batteryRoom = fp.batteryCapacityMWh - batterySOC;
              const chargeRate = Math.min(sparePower, hydroSOC, batteryRoom / BATTERY_EFFICIENCY);
              if (chargeRate > 0) {
                hydroSOC -= chargeRate;
                batterySOC += chargeRate * BATTERY_EFFICIENCY;
              }
            }
          }

          if (gap > 0) {
            backupGen = Math.min(gap, fp.backupPowerMW);
            backupForGap = backupGen;
            gap -= backupGen;
          }
        }
      }

      unmetDemand = Math.max(0, gap);
    } else if (gap <= 0 && fp.batteryCapacityMWh > 0 && batterySOC < fp.batteryCapacityMWh) {
      // Surplus hour — check if actual gap is coming. If so, start backup to pre-charge battery.
      const { unmetMWh: futureUnmet } = lookAhead72h(idx, batterySOC, hydroSOC);
      if (futureUnmet > 0 && fp.backupPowerMW > 0) {
        const roomNow = fp.batteryCapacityMWh - batterySOC;
        const chargeFromBackup = Math.min(fp.backupPowerMW, fp.batteryPowerMW, roomNow / BATTERY_EFFICIENCY);
        if (chargeFromBackup > 0) {
          backupGen = chargeFromBackup;
          batterySOC += chargeFromBackup * BATTERY_EFFICIENCY;
        }
      }
      // Still handle surplus: charge battery from renewables, pump hydro, curtail
      let excess = -gap;
      const batteryRoom = fp.batteryCapacityMWh - batterySOC;
      const batteryCharge = Math.min(excess, batteryRoom / BATTERY_EFFICIENCY);
      if (batteryCharge > 0) {
        batterySOC += batteryCharge * BATTERY_EFFICIENCY;
        excess -= batteryCharge;
      }
      if (excess > 0 && hydroActive && hydroPumpPowerMW > 0) {
        const hRoom = hydroCapMWh - hydroSOC;
        const pumpIn = Math.min(excess, hydroPumpPowerMW, hRoom / hydroPumpEfficiency);
        if (pumpIn > 0) {
          hydroSOC += pumpIn * hydroPumpEfficiency;
          totalHydroPumpedMWh += pumpIn;
          excess -= pumpIn;
        }
      }
      totalCurtailedMWh += excess;
      totalExportedMWh += Math.min(excess, exportCap);
    } else {
      let excess = -gap;

      const batteryRoom = fp.batteryCapacityMWh - batterySOC;
      const batteryCharge = Math.min(excess, batteryRoom / BATTERY_EFFICIENCY);
      if (batteryCharge > 0) {
        batterySOC += batteryCharge * BATTERY_EFFICIENCY;
        excess -= batteryCharge;
      }

      if (excess > 0 && hydroActive && hydroPumpPowerMW > 0) {
        const hRoom = hydroCapMWh - hydroSOC;
        const pumpIn = Math.min(excess, hydroPumpPowerMW, hRoom / hydroPumpEfficiency);
        if (pumpIn > 0) {
          hydroSOC += pumpIn * hydroPumpEfficiency;
          totalHydroPumpedMWh += pumpIn;
          excess -= pumpIn;
        }
      }

      totalCurtailedMWh += excess;
      totalExportedMWh += Math.min(excess, exportCap);
    }

    totalDemandMWh += demand;
    totalRenewableDemandMWh += initialGap;  // Accumulate demand gap our renewable system is responsible for
    totalUnmetMWh += unmetDemand;
    totalBackupMWh += backupGen;
    if (backupGen > 0) {
      hoursWithBackup++;
      // Track peak based on gap-filling only (determines required backup capacity)
      if (backupForGap > maxBackupGenMW) { maxBackupGenMW = backupForGap; maxBackupTimestamp = pre.timestamps[idx]!; }
    }
    if (unmetDemand > 0) {
      hoursWithUnmet++;
      if (unmetDemand > maxUnmetMW) { maxUnmetMW = unmetDemand; maxUnmetTimestamp = pre.timestamps[idx]!; }
    }
  }

  const finalHydroSocPct = hydroCapMWh > 0 ? (hydroSOC / hydroCapMWh) * 100 : 0;
  const finalBatterySocPct = fp.batteryCapacityMWh > 0 ? (batterySOC / fp.batteryCapacityMWh) * 100 : 0;

  return {
    totalDemandMWh, totalRenewableDemandMWh, totalUnmetMWh, totalCurtailedMWh, totalExportedMWh, hoursWithUnmet, maxUnmetMW, maxUnmetTimestamp,
    totalBackupMWh, hoursWithBackup, maxBackupGenMW, maxBackupTimestamp, totalHydroSavedMWh, totalHydroPumpedMWh,
    finalHydroSocPct, finalBatterySocPct,
    totalReplacedSourcesMWh: pre.totalReplacedSourcesMWh,
  };
}
