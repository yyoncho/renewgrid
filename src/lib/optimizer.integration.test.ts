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
    0,
    probeSim.stats.totalReplacedSourcesMWh,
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
      baseStats.totalUnmetMWh, baseStats.totalDemandMWh, pre.length, 0,
      pre.totalReplacedSourcesMWh,
    );

    // Add ~1 GW solar (scale from 1× to ~1.5×, assuming ~2GW installed)
    const moreParams = { windScale: 1, solarScale: 1.5, batteryPowerMW: 0, batteryCapacityMWh: 0, backupPowerMW: 1e9 };
    const moreStats = simulateFast(pre, moreParams);
    const moreCost = computeTotalCost(
      { ...simParams, solarScale: 1.5, backupPowerMW: Math.ceil(moreStats.maxBackupGenMW) },
      DEFAULT_COST_PARAMS,
      moreStats.totalBackupMWh, moreStats.totalCurtailedMWh,
      moreStats.totalUnmetMWh, moreStats.totalDemandMWh, pre.length, 0,
      pre.totalReplacedSourcesMWh,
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

describe('Cost sensitivity', () => {
  function runOptimize(costOverrides: Partial<typeof DEFAULT_COST_PARAMS> = {}) {
    const { yearData, hydroStats } = loadTestData();
    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
    };
    return optimize({
      costParams: { ...DEFAULT_COST_PARAMS, ...costOverrides },
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });
  }

  it('cheaper wind leads to more wind build-out', () => {
    const defaultResult = runOptimize();
    const cheapWindResult = runOptimize({ windCostPerKW: 200 });

    expect(cheapWindResult.windScale).toBeGreaterThan(defaultResult.windScale);
    expect(cheapWindResult.breakdown.lcoe).toBeLessThanOrEqual(defaultResult.breakdown.lcoe);

    console.log(`Cheap wind: wind ${cheapWindResult.windScale}× vs default ${defaultResult.windScale}×, LCOE ${cheapWindResult.breakdown.lcoe.toFixed(1)} vs ${defaultResult.breakdown.lcoe.toFixed(1)}`);
  }, 60000);

  it('cheaper solar leads to more solar build-out', () => {
    const defaultResult = runOptimize();
    const cheapSolarResult = runOptimize({ solarCostPerKW: 100 });

    expect(cheapSolarResult.solarScale).toBeGreaterThan(defaultResult.solarScale);
    expect(cheapSolarResult.breakdown.lcoe).toBeLessThanOrEqual(defaultResult.breakdown.lcoe);

    console.log(`Cheap solar: solar ${cheapSolarResult.solarScale}× vs default ${defaultResult.solarScale}×, LCOE ${cheapSolarResult.breakdown.lcoe.toFixed(1)} vs ${defaultResult.breakdown.lcoe.toFixed(1)}`);
  }, 60000);

  it('cheaper battery leads to more battery build-out', () => {
    const defaultResult = runOptimize();
    const cheapBatteryResult = runOptimize({ batteryCostPerKWh: 30, batteryPowerCostPerKW: 30 });

    expect(cheapBatteryResult.batteryCapacityMWh).toBeGreaterThan(defaultResult.batteryCapacityMWh);
    expect(cheapBatteryResult.breakdown.lcoe).toBeLessThanOrEqual(defaultResult.breakdown.lcoe);

    console.log(`Cheap battery: ${cheapBatteryResult.batteryPowerMW}MW/${cheapBatteryResult.batteryCapacityMWh}MWh vs default ${defaultResult.batteryPowerMW}MW/${defaultResult.batteryCapacityMWh}MWh, LCOE ${cheapBatteryResult.breakdown.lcoe.toFixed(1)} vs ${defaultResult.breakdown.lcoe.toFixed(1)}`);
  }, 60000);

  it('cheaper battery leads to less backup power needed', () => {
    // With cheap batteries, backup pre-charges batteries during low-demand hours,
    // so battery covers peak demand and less peak backup capacity is needed.
    const defaultResult = runOptimize();
    const cheapBatteryResult = runOptimize({ batteryCostPerKWh: 30, batteryPowerCostPerKW: 30 });

    expect(cheapBatteryResult.backupPowerMW).toBeLessThanOrEqual(defaultResult.backupPowerMW);

    console.log(`Cheap battery → less backup: ${cheapBatteryResult.backupPowerMW}MW vs default ${defaultResult.backupPowerMW}MW`);
  }, 60000);

  it('cheaper backup leads to less renewables build-out', () => {
    const defaultResult = runOptimize();
    const cheapBackupResult = runOptimize({ backupCostPerMWh: 20 });

    const defaultRenewables = defaultResult.windScale + defaultResult.solarScale;
    const cheapRenewables = cheapBackupResult.windScale + cheapBackupResult.solarScale;
    expect(cheapRenewables).toBeLessThanOrEqual(defaultRenewables);

    console.log(`Cheap backup: renewables ${cheapRenewables.toFixed(1)}× vs default ${defaultRenewables.toFixed(1)}×, LCOE ${cheapBackupResult.breakdown.lcoe.toFixed(1)} vs ${defaultResult.breakdown.lcoe.toFixed(1)}`);
  }, 60000);

  it('high export price hits export capacity limit', () => {
    // With export price above solar LCOE, optimizer should overbuild renewables
    // to export. But with a tight export cap, exported energy is bounded.
    const { yearData, hydroStats } = loadTestData();
    const exportCapMW = 1000;
    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      exportCapacityMW: exportCapMW,
    };

    const result = optimize({
      costParams: { ...DEFAULT_COST_PARAMS, exportPricePerMWh: 80 },
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    // Simulate the optimized config to get stats
    const optSim = simulate(
      yearData.data,
      { ...simParams, ...result },
      yearData.hydroFilling,
      hydroStats.minFillingMWh,
    );

    const maxPossibleExport = exportCapMW * optSim.hours.length;
    // Exported MWh must be bounded by export capacity
    expect(optSim.stats.totalExportedMWh).toBeLessThanOrEqual(maxPossibleExport);
    // With overbuilt renewables, there should be more curtailed than exported
    expect(optSim.stats.totalCurtailedMWh).toBeGreaterThan(optSim.stats.totalExportedMWh);
    // Export revenue should be based on exported, not curtailed
    expect(result.breakdown.exportRevenue).toBeGreaterThan(0);

    console.log(`High export price: curtailed ${(optSim.stats.totalCurtailedMWh / 1000).toFixed(1)} GWh, exported ${(optSim.stats.totalExportedMWh / 1000).toFixed(1)} GWh (cap ${exportCapMW} MW), renewables ${(result.windScale + result.solarScale).toFixed(1)}×`);
  }, 60000);

  it('extreme backup CAPEX produces LCOE below 500 EUR/MWh', () => {
    // With backup turbine CAPEX at 50000 EUR/kW (100x normal), the optimizer
    // should reduce backup capacity by building more renewables+battery,
    // not just accept the same config at absurd cost.
    const defaultResult = runOptimize();
    const extremeResult = runOptimize({ backupCapexPerKW: 50000 });

    // LCOE must be finite and reasonable — not > 500 EUR/MWh
    expect(extremeResult.breakdown.lcoe).toBeGreaterThan(0);
    expect(extremeResult.breakdown.lcoe).toBeLessThan(500);
    expect(isFinite(extremeResult.breakdown.lcoe)).toBe(true);

    // Should build less or equal backup than default (backup is expensive)
    expect(extremeResult.backupPowerMW).toBeLessThanOrEqual(defaultResult.backupPowerMW);

    console.log(`Extreme backup CAPEX: LCOE ${extremeResult.breakdown.lcoe.toFixed(1)} (default ${defaultResult.breakdown.lcoe.toFixed(1)}), backup ${extremeResult.backupPowerMW}MW (default ${defaultResult.backupPowerMW}MW)`);
  }, 60000);

  it('absurd backup CAPEX (500M EUR/kW) achieves 100% renewable', () => {
    // With backup CAPEX so high it's effectively infinite, the optimizer
    // must find a zero-backup solution with reasonable LCOE.
    const extremeResult = runOptimize({ backupCapexPerKW: 499999950 });

    expect(extremeResult.breakdown.lcoe).toBeGreaterThan(0);
    expect(extremeResult.breakdown.lcoe).toBeLessThan(500);
    expect(extremeResult.backupPowerMW).toBe(0);
    expect(extremeResult.breakdown.backupCapex).toBe(0);

    console.log(`Absurd backup CAPEX: LCOE ${extremeResult.breakdown.lcoe.toFixed(1)}, backup ${extremeResult.backupPowerMW}MW`);
  }, 60000);

  it('extreme backup fuel cost achieves 100% renewable (zero backup)', () => {
    const extremeResult = runOptimize({ backupCostPerMWh: 50000 });

    expect(extremeResult.breakdown.lcoe).toBeGreaterThan(0);
    expect(extremeResult.breakdown.lcoe).toBeLessThan(500);
    expect(isFinite(extremeResult.breakdown.lcoe)).toBe(true);

    // With gas fuel at 50000 EUR/MWh, the optimizer must achieve 100% renewable:
    // zero backup capacity and zero backup fuel usage (opex)
    expect(extremeResult.backupPowerMW).toBe(0);
    expect(extremeResult.breakdown.backupOpex).toBe(0);
    expect(extremeResult.breakdown.backupCapex).toBe(0);

    console.log(`Extreme backup fuel: LCOE ${extremeResult.breakdown.lcoe.toFixed(1)}, backup ${extremeResult.backupPowerMW}MW, backupOpex=${extremeResult.breakdown.backupOpex.toFixed(0)}`);
  }, 60000);

  it('cheap solar + cheap battery together yields significantly lower LCOE', () => {
    const defaultResult = runOptimize();
    const cheapComboResult = runOptimize({ solarCostPerKW: 100, batteryCostPerKWh: 30, batteryPowerCostPerKW: 30 });

    // At least 20% lower LCOE
    expect(cheapComboResult.breakdown.lcoe).toBeLessThan(defaultResult.breakdown.lcoe * 0.8);
    expect(cheapComboResult.breakdown.lcoe).toBeGreaterThan(0);
    expect(isFinite(cheapComboResult.breakdown.lcoe)).toBe(true);

    console.log(`Cheap solar+battery combo: LCOE ${cheapComboResult.breakdown.lcoe.toFixed(1)} vs default ${defaultResult.breakdown.lcoe.toFixed(1)} (${((1 - cheapComboResult.breakdown.lcoe / defaultResult.breakdown.lcoe) * 100).toFixed(0)}% reduction)`);
  }, 60000);
});

describe('Solar+battery only (no wind, no gas)', () => {
  // Scenario: extremely cheap solar + batteries, wind frozen at 1×, no backup.
  // Replaces all coal, gas, nuclear. Hydro + solar + battery must cover demand.
  it('ultra-cheap solar+battery with no wind/gas achieves reasonable LCOE', () => {
    const { yearData, hydroStats } = loadTestData();

    const simParams = {
      ...DEFAULT_PARAMS,
      replaceCoal: true,
      replaceGas: true,
      replaceNuclear: true,
      windScale: 0,
    };

    const costParams = {
      ...DEFAULT_COST_PARAMS,
      solarCostPerKW: 30,           // ~17× cheaper than default
      batteryCostPerKWh: 15,        // ~8× cheaper than default
      batteryPowerCostPerKW: 15,    // ~10× cheaper than default
      windCostPerKW: 1e9,           // prohibitively expensive — no wind build-out
      backupCostPerMWh: 1e9,        // prohibitively expensive — no gas backup
      backupCapexPerKW: 1e9,
    };

    const bounds = {
      ...DEFAULT_BOUNDS,
      windScale: [0, 0] as [number, number],   // no wind at all
      backupPowerMW: [0, 0] as [number, number], // no backup
    };

    const result = optimize({
      costParams,
      bounds,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    const optSim = simulate(
      yearData.data,
      { ...simParams, ...result },
      yearData.hydroFilling,
      hydroStats.minFillingMWh,
    );

    const backupPct = optSim.stats.totalBackupMWh / optSim.stats.totalDemandMWh;
    const unmetPct = optSim.stats.totalUnmetMWh / optSim.stats.totalDemandMWh;

    console.log(
      `Ultra-cheap solar+battery (no wind/gas): Solar ${result.solarScale.toFixed(1)}×, ` +
      `Battery ${result.batteryPowerMW.toFixed(0)}MW/${result.batteryCapacityMWh.toFixed(0)}MWh, ` +
      `LCOE ${result.breakdown.lcoe.toFixed(1)} EUR/MWh, ` +
      `backup=${(backupPct * 100).toFixed(1)}%, unmet=${(unmetPct * 100).toFixed(2)}%`
    );

    // Optimizer must build substantial solar to cover nights/winter via battery
    expect(result.solarScale).toBeGreaterThan(2);
    // Battery must be built (essential for night coverage)
    expect(result.batteryCapacityMWh).toBeGreaterThan(1000);
    // Wind must be zero (frozen by bounds)
    expect(result.windScale).toBe(0);
    // No backup
    expect(result.backupPowerMW).toBe(0);
    // No unmet demand despite zero backup
    expect(unmetPct).toBe(0);
    // LCOE must be finite and reasonable. Without wind, Bulgaria's winter needs large
    // battery storage, so LCOE is higher than with wind but still well below 200 EUR/MWh.
    expect(result.breakdown.lcoe).toBeGreaterThan(0);
    expect(result.breakdown.lcoe).toBeLessThan(200);
    expect(isFinite(result.breakdown.lcoe)).toBe(true);
  }, 60000);
});
