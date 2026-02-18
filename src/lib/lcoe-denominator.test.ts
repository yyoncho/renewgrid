import { describe, it, expect } from 'vitest';
import { simulate } from './simulate';
import { computeTotalCost } from './optimizer';
import { DEFAULT_COST_PARAMS } from '../types/optimizer';
import { DEFAULT_PARAMS } from '../types/simulator';
import type { HourlyRecord, GenerationKey } from '../types';
import { GENERATION_KEYS } from '../types';
import { readFileSync } from 'fs';
import { join } from 'path';

function makeHour(t: string, demand: number, gen: Partial<Record<GenerationKey, number>> = {}): HourlyRecord {
  const rec: Record<string, number | string | null> = { t, demand };
  for (const key of GENERATION_KEYS) rec[key] = gen[key] ?? 0;
  return rec as unknown as HourlyRecord;
}

function loadTestData() {
  const yearData = JSON.parse(readFileSync(join(process.cwd(), 'public/data/2025.json'), 'utf-8'));
  const hydroStats = JSON.parse(readFileSync(join(process.cwd(), 'public/data/hydro-stats.json'), 'utf-8'));
  return { yearData, hydroStats };
}

describe('LCOE denominator: totalReplacedSourcesMWh', () => {
  it('totalReplacedSourcesMWh equals import MWh when only replaceImport=true', () => {
    // 24 hours: 1000 MW demand, 700 MW solar, 300 MW import
    const data = Array.from({ length: 24 }, (_, i) =>
      makeHour(`2025-01-01T${String(i).padStart(2,'0')}:00`, 1000, { solar: 700, other: 300 })
    );
    const params = { ...DEFAULT_PARAMS, replaceCoal: false, replaceGas: false, replaceNuclear: false, replaceImport: true, windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 1e6, hydroPowerMW: 0, hydroCapacityGWh: 0, hydroInitialSocPct: 0, hydroPumpPowerMW: 0 };
    const result = simulate(data, params);
    // 300 MW * 24 hours = 7200 MWh
    expect(result.stats.totalReplacedSourcesMWh).toBeCloseTo(7200, 0);
  });

  it('totalReplacedSourcesMWh is 0 when nothing is replaced', () => {
    const data = [makeHour('2025-01-01T00:00', 1000, { solar: 700, other: 300 })];
    const params = { ...DEFAULT_PARAMS, replaceCoal: false, replaceGas: false, replaceNuclear: false, replaceImport: false, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 0, hydroPowerMW: 0, hydroCapacityGWh: 0, hydroInitialSocPct: 0, hydroPumpPowerMW: 0 };
    const result = simulate(data, params);
    expect(result.stats.totalReplacedSourcesMWh).toBe(0);
  });

  it('LCOE is not artificially low with replaceCoal only (real data)', () => {
    // Replace only coal (not full demand). LCOE denominator = coal MWh (partial),
    // so LCOE should be much higher than if totalDemandMWh were used as denominator.
    const { yearData, hydroStats } = loadTestData();
    const params = { ...DEFAULT_PARAMS, replaceCoal: true, replaceGas: false, replaceNuclear: false, replaceImport: false, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 1e9 };
    const result = simulate(yearData.data, params, yearData.hydroFilling, hydroStats.minFillingMWh);
    // Verify we actually replaced something
    expect(result.stats.totalReplacedSourcesMWh).toBeGreaterThan(0);
    const lcoePartial = computeTotalCost(
      { ...params, backupPowerMW: Math.ceil(result.stats.maxBackupGenMW) },
      DEFAULT_COST_PARAMS,
      result.stats.totalBackupMWh, result.stats.totalCurtailedMWh,
      result.stats.totalUnmetMWh, result.stats.totalDemandMWh,
      yearData.data.length, 0,
      result.stats.totalReplacedSourcesMWh,
    );
    // LCOE using full demand as denominator (the old bug behaviour)
    const lcoeFullDemand = computeTotalCost(
      { ...params, backupPowerMW: Math.ceil(result.stats.maxBackupGenMW) },
      DEFAULT_COST_PARAMS,
      result.stats.totalBackupMWh, result.stats.totalCurtailedMWh,
      result.stats.totalUnmetMWh, result.stats.totalDemandMWh,
      yearData.data.length, 0,
      0, // fallback to totalDemandMWh
    );
    // When replacing only a subset, LCOE denominator is smaller → LCOE should be higher
    // Coal is roughly 20-40% of demand, so LCOE should be 2-5x larger
    expect(lcoePartial.lcoe).toBeGreaterThan(lcoeFullDemand.lcoe);
    expect(isFinite(lcoePartial.lcoe)).toBe(true);
    console.log(`replaceCoal only LCOE: partial=${lcoePartial.lcoe.toFixed(1)} EUR/MWh, fullDemand=${lcoeFullDemand.lcoe.toFixed(1)} EUR/MWh, replaced=${(result.stats.totalReplacedSourcesMWh/1e6).toFixed(2)} TWh`);
  }, 15000);

  it('LCOE is not artificially low with replaceImport only (real data)', () => {
    const { yearData, hydroStats } = loadTestData();
    const params = { ...DEFAULT_PARAMS, replaceCoal: false, replaceGas: false, replaceNuclear: false, replaceImport: true, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 1e9 };
    const result = simulate(yearData.data, params, yearData.hydroFilling, hydroStats.minFillingMWh);
    expect(result.stats.totalReplacedSourcesMWh).toBeGreaterThan(0);
    const lcoePartial = computeTotalCost(
      { ...params, backupPowerMW: Math.ceil(result.stats.maxBackupGenMW) },
      DEFAULT_COST_PARAMS,
      result.stats.totalBackupMWh, result.stats.totalCurtailedMWh,
      result.stats.totalUnmetMWh, result.stats.totalDemandMWh,
      yearData.data.length, 0,
      result.stats.totalReplacedSourcesMWh,
    );
    const lcoeFullDemand = computeTotalCost(
      { ...params, backupPowerMW: Math.ceil(result.stats.maxBackupGenMW) },
      DEFAULT_COST_PARAMS,
      result.stats.totalBackupMWh, result.stats.totalCurtailedMWh,
      result.stats.totalUnmetMWh, result.stats.totalDemandMWh,
      yearData.data.length, 0,
      0,
    );
    expect(lcoePartial.lcoe).toBeGreaterThan(lcoeFullDemand.lcoe);
    expect(lcoePartial.lcoe).toBeGreaterThan(30); // import is ~5-10% of demand → LCOE >> 13 EUR/MWh
    console.log(`replaceImport only LCOE: partial=${lcoePartial.lcoe.toFixed(1)} EUR/MWh, fullDemand=${lcoeFullDemand.lcoe.toFixed(1)} EUR/MWh, replaced=${(result.stats.totalReplacedSourcesMWh/1e6).toFixed(2)} TWh`);
  }, 15000);

  it('LCOE falls back to totalDemandMWh when lcoeDenominatorMWh=0', () => {
    const data = [makeHour('2025-01-01T00:00', 1000, { solar: 700, other: 300 })];
    const params = { ...DEFAULT_PARAMS, replaceCoal: false, replaceGas: false, replaceNuclear: false, replaceImport: false, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 0, hydroPowerMW: 0, hydroCapacityGWh: 0, hydroInitialSocPct: 0, hydroPumpPowerMW: 0 };
    const result = simulate(data, params);
    const lcoeWithFallback = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 0, result.stats.totalDemandMWh, 1, 0, 0);
    const lcoeWithDemand = computeTotalCost(params, DEFAULT_COST_PARAMS, 0, 0, 0, result.stats.totalDemandMWh, 1, 0);
    expect(lcoeWithFallback.lcoe).toBeCloseTo(lcoeWithDemand.lcoe, 5);
  });
});
