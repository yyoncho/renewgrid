import { GENERATION_KEYS } from '../types';
import type { HourlyRecord, GenerationKey, HydroFillingRecord } from '../types';
import type { SimulatorParams } from '../types/simulator';

const COAL_KEYS = new Set<GenerationKey>(['fossil_lignite', 'fossil_hard_coal', 'fossil_coal_gas']);
const GAS_KEYS = new Set<GenerationKey>(['fossil_gas']);
const NUCLEAR_KEYS = new Set<GenerationKey>(['nuclear']);
const IMPORT_KEYS = new Set<GenerationKey>(['other']);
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
  unmetDemand: number;
}

export interface SimStats {
  totalUnmetMWh: number;
  totalCurtailedMWh: number;
  hoursWithUnmet: number;
  maxUnmetMW: number;
  totalHydroSavedMWh: number;
  totalHydroPumpedMWh: number;
  finalHydroSocPct: number;
  finalBatterySocPct: number;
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
  let batterySOC = 0;
  let hydroSOC = getInitialHydroSoc(simData[0]?.t ?? '', params, hydroFilling, historicalMinMWh);
  // Clamp to capacity
  hydroSOC = Math.min(hydroSOC, hydroCapMWh);
  let backupRemaining = params.backupCapacityMWh;

  let totalUnmetMWh = 0;
  let totalCurtailedMWh = 0;
  let hoursWithUnmet = 0;
  let maxUnmetMW = 0;
  let totalHydroSavedMWh = 0;
  let totalHydroPumpedMWh = 0;

  // --- Pass 1: Pre-compute generation and raw gaps ---
  const precomputed = simData.map((hour) => {
    const demand = hour.demand ?? 0;
    const generation = {} as Record<GenerationKey, number>;
    let totalGen = 0;
    let hydroDispatchableGen = 0;

    for (const key of GENERATION_KEYS) {
      let value = hour[key] ?? 0;
      if (params.replaceCoal && COAL_KEYS.has(key)) value = 0;
      if (params.replaceGas && GAS_KEYS.has(key)) value = 0;
      if (params.replaceNuclear && NUCLEAR_KEYS.has(key)) value = 0;
      if (params.replaceImport && IMPORT_KEYS.has(key)) value = 0;
      if (WIND_KEYS.has(key)) value *= params.windScale;
      if (SOLAR_KEYS.has(key)) value *= params.solarScale;
      generation[key] = value;
      totalGen += value;
      if (HYDRO_DISPATCHABLE_KEYS.has(key)) hydroDispatchableGen += value;
    }

    return { t: hour.t, demand, generation, totalGen, hydroDispatchableGen };
  });

  // --- Prefix sums for O(1) look-ahead deficit queries ---
  // deficitPrefix[i] = sum of max(0, gap) for hours 0..i-1
  const deficitPrefix = new Float64Array(precomputed.length + 1);
  for (let i = 0; i < precomputed.length; i++) {
    const gap = precomputed[i]!.demand - precomputed[i]!.totalGen;
    deficitPrefix[i + 1] = deficitPrefix[i]! + Math.max(0, gap);
  }

  function getLookAheadDeficit(idx: number): number {
    const endIdx = Math.min(idx + LOOKAHEAD_HOURS, precomputed.length);
    return deficitPrefix[endIdx]! - deficitPrefix[idx]!;
  }

  // --- Pass 2: Dispatch with look-ahead ---
  const hours = precomputed.map((pre, idx) => {
    // Clone generation so hydro-saving can mutate it
    const generation = { ...pre.generation };
    const { demand, hydroDispatchableGen } = pre;

    let gap = demand - pre.totalGen;
    let batteryDischarge = 0;
    let batteryChargeIn = 0;
    let hydroDispatch = 0;
    let hydroSaved = 0;
    let hydroPumpedIn = 0;
    let backupGen = 0;
    let curtailed = 0;
    let unmetDemand = 0;

    if (gap > 0) {
      // Look-ahead: can hydro cover the next 72h of deficit?
      const upcomingDeficit = getLookAheadDeficit(idx);
      const hydroFirst = hydroSOC >= upcomingDeficit;

      if (hydroFirst) {
        // Hydro has plenty — use it first, preserve battery for peaks
        const hd = Math.min(gap, params.hydroPowerMW, hydroSOC);
        hydroDispatch = hd;
        hydroSOC -= hd;
        gap -= hd;

        if (gap > 0) {
          const bd = Math.min(gap, params.batteryPowerMW, batterySOC);
          batteryDischarge = bd;
          batterySOC -= bd;
          gap -= bd;
        }
      } else {
        // Hydro is running low — use battery first, preserve hydro
        const bd = Math.min(gap, params.batteryPowerMW, batterySOC);
        batteryDischarge = bd;
        batterySOC -= bd;
        gap -= bd;

        if (gap > 0) {
          const hd = Math.min(gap, params.hydroPowerMW, hydroSOC);
          hydroDispatch = hd;
          hydroSOC -= hd;
          gap -= hd;
        }
      }

      if (gap > 0) {
        const bg = Math.min(gap, params.backupPowerMW, backupRemaining);
        backupGen = bg;
        backupRemaining -= bg;
        gap -= bg;
      }

      unmetDemand = Math.max(0, gap);
    } else {
      // Excess: charge battery → save hydro → pump hydro → curtail
      let excess = -gap;

      // Charge battery
      const batteryRoom = params.batteryCapacityMWh - batterySOC;
      const batteryCharge = Math.min(excess, params.batteryPowerMW, batteryRoom / BATTERY_EFFICIENCY);
      if (batteryCharge > 0) {
        batterySOC += batteryCharge * BATTERY_EFFICIENCY;
        batteryChargeIn = batteryCharge;
        excess -= batteryCharge;
      }

      // Save hydro: reduce dispatchable hydro generation, preserve reservoir water.
      // This is 100% efficient — the water simply stays in the reservoir.
      if (excess > 0 && hydroDispatchableGen > 0) {
        const hydroRoom = hydroCapMWh - hydroSOC;
        const saveable = Math.min(excess, hydroDispatchableGen, hydroRoom);
        if (saveable > 0) {
          hydroSOC += saveable;
          hydroSaved = saveable;
          totalHydroSavedMWh += saveable;
          // Reduce generation values proportionally (shows reduced dispatch in chart)
          const ratio = saveable / hydroDispatchableGen;
          for (const key of HYDRO_DISPATCHABLE_KEYS) {
            generation[key] *= (1 - ratio);
          }
          excess -= saveable;
        }
      }

      // Pump hydro (if enabled)
      if (excess > 0 && params.hydroPumpPowerMW > 0) {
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

    totalUnmetMWh += unmetDemand;
    totalCurtailedMWh += curtailed;
    if (unmetDemand > 0) hoursWithUnmet++;
    if (unmetDemand > maxUnmetMW) maxUnmetMW = unmetDemand;

    return {
      t: pre.t, demand, generation,
      batteryDischarge, batteryChargeIn, batterySOC,
      hydroDispatch, hydroSaved, hydroPumpedIn, hydroSOC,
      backupGen, curtailed, unmetDemand,
    };
  });

  const finalHydroSocPct = hydroCapMWh > 0 ? (hydroSOC / hydroCapMWh) * 100 : 0;
  const finalBatterySocPct = params.batteryCapacityMWh > 0
    ? (batterySOC / params.batteryCapacityMWh) * 100
    : 0;

  return {
    hours,
    stats: {
      totalUnmetMWh, totalCurtailedMWh, hoursWithUnmet, maxUnmetMW,
      totalHydroSavedMWh, totalHydroPumpedMWh, finalHydroSocPct, finalBatterySocPct,
    },
  };
}
