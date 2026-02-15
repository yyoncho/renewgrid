import { describe, it, expect } from 'vitest';
import { optimize, computeTotalCost } from './optimizer';
import { simulate, preprocessForOptimizer, simulateFast } from './simulate';
import { DEFAULT_COST_PARAMS, DEFAULT_BOUNDS } from '../types/optimizer';
import { DEFAULT_PARAMS } from '../types/simulator';
import type { YearData } from '../types';
import { readFileSync } from 'fs';
import { join } from 'path';

// Helper: load 2025 data and hydro stats
function loadTestData() {
  const dataPath = join(process.cwd(), 'public/data/2025.json');
  const yearData: YearData = JSON.parse(readFileSync(dataPath, 'utf-8'));
  const hydroStatsPath = join(process.cwd(), 'public/data/hydro-stats.json');
  const hydroStats = JSON.parse(readFileSync(hydroStatsPath, 'utf-8'));
  return { yearData, hydroStats };
}

// Helper: compute baseline LCOE (1× wind, 1× solar, no battery, backup covers all gaps)
function computeBaselineLcoe(
  yearData: YearData,
  hydroStats: { minFillingMWh: number },
  simParams: typeof DEFAULT_PARAMS,
  costParams = DEFAULT_COST_PARAMS,
) {
  // First probe with unlimited backup to find how much backup is needed
  const probeSim = simulate(
    yearData.data,
    { ...simParams, backupPowerMW: 1e9 },
    yearData.hydroFilling,
    hydroStats.minFillingMWh,
  );
  const neededBackup = Math.ceil(probeSim.stats.maxBackupGenMW);
  const baselineCost = computeTotalCost(
    { ...simParams, backupPowerMW: neededBackup },
    costParams,
    probeSim.stats.totalBackupMWh,
    probeSim.stats.totalCurtailedMWh,
    probeSim.stats.totalUnmetMWh,
    probeSim.stats.totalDemandMWh,
    yearData.data.length,
  );
  return baselineCost.lcoe;
}

describe('Optimizer integration tests with real data', () => {
  it('builds renewables and beats baseline LCOE (nuclear replacement)', () => {
    const { yearData, hydroStats } = loadTestData();
    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
    };

    const baselineLcoe = computeBaselineLcoe(yearData, hydroStats, simParams);

    const result = optimize({
      costParams: DEFAULT_COST_PARAMS,
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    // Must build renewables (not just use 100% backup)
    expect(result.windScale + result.solarScale).toBeGreaterThan(2);

    // LCOE must be <= baseline (adding cheap renewables should help)
    expect(result.breakdown.lcoe).toBeLessThanOrEqual(baselineLcoe);

    // LCOE must be reasonable and finite
    expect(result.breakdown.lcoe).toBeGreaterThan(0);
    expect(result.breakdown.lcoe).toBeLessThan(200);
    expect(isFinite(result.breakdown.lcoe)).toBe(true);

    // Backup should not be 100% of demand
    const optSim = simulate(yearData.data, { ...simParams, ...result }, yearData.hydroFilling, hydroStats.minFillingMWh);
    const backupPct = optSim.stats.totalBackupMWh / optSim.stats.totalDemandMWh;
    expect(backupPct).toBeLessThan(0.9);

    console.log(`Nuclear replacement: Wind ${result.windScale}×, Solar ${result.solarScale}×, Battery ${result.batteryPowerMW}MW/${result.batteryCapacityMWh}MWh, Backup ${result.backupPowerMW}MW, LCOE ${result.breakdown.lcoe.toFixed(1)} (baseline ${baselineLcoe.toFixed(1)}), backup=${(backupPct * 100).toFixed(1)}%`);
  }, 30000);

  it('cheap solar produces lower LCOE than default costs', () => {
    const { yearData, hydroStats } = loadTestData();
    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
    };

    const defaultResult = optimize({
      costParams: DEFAULT_COST_PARAMS,
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    const cheapSolarResult = optimize({
      costParams: { ...DEFAULT_COST_PARAMS, solarCostPerKW: 100 },
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    // Cheap solar should produce lower or equal LCOE
    expect(cheapSolarResult.breakdown.lcoe).toBeLessThanOrEqual(defaultResult.breakdown.lcoe);

    // Should be reasonable, not absurd (regression: was 26,624 EUR/MWh)
    expect(cheapSolarResult.breakdown.lcoe).toBeLessThan(200);
    expect(cheapSolarResult.breakdown.lcoe).toBeGreaterThan(0);
    expect(isFinite(cheapSolarResult.breakdown.lcoe)).toBe(true);

    console.log(`Cheap solar: LCOE ${cheapSolarResult.breakdown.lcoe.toFixed(1)} vs default ${defaultResult.breakdown.lcoe.toFixed(1)}`);
  }, 60000);

  it('expensive backup leads to more renewables build-out', () => {
    const { yearData, hydroStats } = loadTestData();
    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
    };

    const defaultResult = optimize({
      costParams: DEFAULT_COST_PARAMS,
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    const expensiveBackupResult = optimize({
      costParams: { ...DEFAULT_COST_PARAMS, backupCostPerMWh: 5000 },
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    // With expensive backup, should build more renewables+storage
    const defaultRenewables = defaultResult.windScale + defaultResult.solarScale;
    const expensiveRenewables = expensiveBackupResult.windScale + expensiveBackupResult.solarScale;
    expect(expensiveRenewables).toBeGreaterThanOrEqual(defaultRenewables);

    // Should be finite and positive
    expect(expensiveBackupResult.breakdown.lcoe).toBeGreaterThan(0);
    expect(isFinite(expensiveBackupResult.breakdown.lcoe)).toBe(true);

    console.log(`Expensive backup: Wind ${expensiveBackupResult.windScale}×, Solar ${expensiveBackupResult.solarScale}×, Battery ${expensiveBackupResult.batteryPowerMW}MW/${expensiveBackupResult.batteryCapacityMWh}MWh, LCOE ${expensiveBackupResult.breakdown.lcoe.toFixed(1)}`);
  }, 60000);

  it('adding 1 GW of solar to backup-heavy system reduces LCOE', () => {
    // Regression test: adding cheap renewables (standalone LCOE ~40 EUR/MWh) to a system
    // using expensive backup (120 EUR/MWh) must reduce system LCOE, not increase it.
    const { yearData, hydroStats } = loadTestData();
    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
    };

    const pre = preprocessForOptimizer(yearData.data, simParams, yearData.hydroFilling, hydroStats.minFillingMWh);

    // Baseline: 1× wind, 1× solar, backup derived
    const baseParams = { windScale: 1, solarScale: 1, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 1e9 };
    const baseStats = simulateFast(pre, baseParams);
    const baseCost = computeTotalCost(
      { ...simParams, backupPowerMW: Math.ceil(baseStats.maxBackupGenMW) },
      DEFAULT_COST_PARAMS,
      baseStats.totalBackupMWh, baseStats.totalCurtailedMWh,
      baseStats.totalUnmetMWh, baseStats.totalDemandMWh, pre.length,
    );

    // Add ~1 GW solar (scale from 1× to ~1.5×, assuming ~2GW installed)
    const moreParams = { windScale: 1, solarScale: 1.5, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 1e9 };
    const moreStats = simulateFast(pre, moreParams);
    const moreCost = computeTotalCost(
      { ...simParams, solarScale: 1.5, backupPowerMW: Math.ceil(moreStats.maxBackupGenMW) },
      DEFAULT_COST_PARAMS,
      moreStats.totalBackupMWh, moreStats.totalCurtailedMWh,
      moreStats.totalUnmetMWh, moreStats.totalDemandMWh, pre.length,
    );

    // Adding solar should reduce LCOE (solar LCOE ~40 displaces backup at 120)
    expect(moreCost.lcoe).toBeLessThan(baseCost.lcoe);

    console.log(`Adding solar: baseline LCOE=${baseCost.lcoe.toFixed(1)}, with 1.5× solar LCOE=${moreCost.lcoe.toFixed(1)}`);
  }, 30000);

  it('LCOE is never negative, infinite, or absurdly high', () => {
    const { yearData, hydroStats } = loadTestData();
    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
    };

    const result = optimize({
      costParams: DEFAULT_COST_PARAMS,
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    // Regression: was 275.7 EUR/MWh and 26,624 EUR/MWh
    expect(result.breakdown.lcoe).toBeGreaterThan(0);
    expect(result.breakdown.lcoe).toBeLessThan(200);
    expect(isFinite(result.breakdown.lcoe)).toBe(true);
    expect(result.totalCost).toBeGreaterThan(0);
    expect(isFinite(result.totalCost)).toBe(true);
  }, 30000);
});
