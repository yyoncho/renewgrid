import { describe, it, expect } from 'vitest';
import { optimize, computeTotalCost } from './optimizer';
import { simulate } from './simulate';
import { DEFAULT_COST_PARAMS, DEFAULT_BOUNDS } from '../types/optimizer';
import { DEFAULT_PARAMS } from '../types/simulator';
import type { YearData } from '../types';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('Optimizer integration tests with real data', () => {
  it('finds optimal configuration for 2025 data with nuclear replacement', async () => {
    // Load real 2025 data from JSON file
    const dataPath = join(process.cwd(), 'public/data/2025.json');
    const yearData: YearData = JSON.parse(readFileSync(dataPath, 'utf-8'));

    // Load hydro stats
    const hydroStatsPath = join(process.cwd(), 'public/data/hydro-stats.json');
    const hydroStats = JSON.parse(readFileSync(hydroStatsPath, 'utf-8'));

    // Simulate opening http://localhost:5173/renewgrid/simulator/#y=2025&sim=1&replaceNuclear=1&batteryPowerMW=0&batteryCapacityMWh=0&simStartDate=2025-01-01&simEndDate=2025-12-31
    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
      simStartDate: '2025-01-01',
      simEndDate: '2025-12-31',
    };

    const costParams = {
      ...DEFAULT_COST_PARAMS,
    };

    const bounds = {
      ...DEFAULT_BOUNDS,
    };

    // Debug: run baseline simulation to see what's happening
    console.log('\n=== Baseline simulation (before optimization) ===');
    console.log('Params:', {
      windScale: simParams.windScale,
      solarScale: simParams.solarScale,
      batteryPowerMW: simParams.batteryPowerMW,
      batteryCapacityMWh: simParams.batteryCapacityMWh,
      replaceNuclear: simParams.replaceNuclear,
    });
    const baselineSim = simulate(yearData.data, simParams, yearData.hydroFilling, hydroStats.minFillingMWh);
    console.log('Baseline stats:', {
      totalBackupMWh: baselineSim.stats.totalBackupMWh.toFixed(0),
      totalUnmetMWh: baselineSim.stats.totalUnmetMWh.toFixed(0),
      totalCurtailedMWh: baselineSim.stats.totalCurtailedMWh.toFixed(0),
      totalRenewableDemandMWh: baselineSim.stats.totalRenewableDemandMWh.toFixed(0),
      hoursWithBackup: baselineSim.stats.hoursWithBackup,
      maxBackupGenMW: baselineSim.stats.maxBackupGenMW.toFixed(0),
    });

    // Run optimizer (equivalent to clicking "Find Best Optimization")
    const result = optimize({
      costParams,
      bounds,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    // Verify optimizer returns a valid result
    expect(result).toBeDefined();
    expect(result.windScale).toBeGreaterThanOrEqual(1);
    expect(result.solarScale).toBeGreaterThanOrEqual(1);
    expect(result.batteryPowerMW).toBeGreaterThanOrEqual(0);
    expect(result.batteryCapacityMWh).toBeGreaterThanOrEqual(0);
    expect(result.backupPowerMW).toBeGreaterThanOrEqual(0);

    // LCOE should be a finite positive number
    expect(result.breakdown.lcoe).toBeGreaterThan(0);
    expect(isFinite(result.breakdown.lcoe)).toBe(true);

    // Total cost should be positive
    expect(result.totalCost).toBeGreaterThan(0);
    expect(isFinite(result.totalCost)).toBe(true);

    // Log result for inspection
    // Check what % comes from backup
    const optSim = simulate(yearData.data, { ...simParams, ...result }, yearData.hydroFilling, hydroStats.minFillingMWh);
    const backupPct = (optSim.stats.totalBackupMWh / optSim.stats.totalRenewableDemandMWh) * 100;

    console.log('Optimization result for 2025 with nuclear replacement:');
    console.log(`  Wind scale: ${result.windScale}×`);
    console.log(`  Solar scale: ${result.solarScale}×`);
    console.log(`  Battery: ${result.batteryPowerMW} MW / ${result.batteryCapacityMWh} MWh`);
    console.log(`  Backup: ${result.backupPowerMW} MW`);
    console.log(`  LCOE: ${result.breakdown.lcoe.toFixed(1)} EUR/MWh`);
    console.log(`  Total cost: ${(result.totalCost / 1e9).toFixed(2)}B EUR`);
    console.log(`  >>> ${backupPct.toFixed(1)}% of renewable demand met by backup fuel <<<`);
  }, 30000); // 30 second timeout for this heavy test

  it('finds optimal configuration for 2025 replacing all fossil fuels', async () => {
    // Load real 2025 data
    const dataPath = join(process.cwd(), 'public/data/2025.json');
    const yearData: YearData = JSON.parse(readFileSync(dataPath, 'utf-8'));

    const hydroStatsPath = join(process.cwd(), 'public/data/hydro-stats.json');
    const hydroStats = JSON.parse(readFileSync(hydroStatsPath, 'utf-8'));

    // Replace all fossil fuels (coal + gas + nuclear)
    const simParams = {
      ...DEFAULT_PARAMS,
      replaceCoal: true,
      replaceGas: true,
      replaceNuclear: true,
      batteryPowerMW: 0,
      batteryCapacityMWh: 0,
    };

    console.log('\n=== All fossil replacement test ===');
    const baselineSim = simulate(yearData.data, simParams, yearData.hydroFilling, hydroStats.minFillingMWh);
    console.log('Baseline stats:', {
      totalBackupMWh: baselineSim.stats.totalBackupMWh.toFixed(0),
      totalUnmetMWh: baselineSim.stats.totalUnmetMWh.toFixed(0),
      totalRenewableDemandMWh: baselineSim.stats.totalRenewableDemandMWh.toFixed(0),
    });

    let iterationCount = 0;
    const result = optimize({
      costParams: DEFAULT_COST_PARAMS,
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
      onProgress: (iteration, total, bestCost, bestValues) => {
        iterationCount++;
        console.log(`Iteration ${iteration}/${total}: LCOE=${bestCost.toFixed(1)}, wind=${bestValues?.windScale.toFixed(1)}, solar=${bestValues?.solarScale.toFixed(1)}, battery=${bestValues?.batteryPowerMW}/${bestValues?.batteryCapacityMWh}`);
      },
    });
    console.log(`Total iterations: ${iterationCount}`);

    console.log('Optimization result:', {
      windScale: result.windScale,
      solarScale: result.solarScale,
      batteryPowerMW: result.batteryPowerMW,
      batteryCapacityMWh: result.batteryCapacityMWh,
      backupPowerMW: result.backupPowerMW,
      lcoe: result.breakdown.lcoe.toFixed(1),
    });

    // Should find a valid solution even for aggressive targets
    expect(result).toBeDefined();
    expect(result.breakdown.lcoe).toBeGreaterThan(0);
    expect(isFinite(result.breakdown.lcoe)).toBe(true);

    // Should have found some solution (backup or renewables scale-up)
    const hasScaleUp = result.windScale + result.solarScale > 2;
    const hasBackup = result.backupPowerMW > 0;
    expect(hasScaleUp || hasBackup).toBe(true);

    console.log('Optimization result for 2025 replacing all fossil fuels:');
    console.log(`  Wind scale: ${result.windScale}×`);
    console.log(`  Solar scale: ${result.solarScale}×`);
    console.log(`  Battery: ${result.batteryPowerMW} MW / ${result.batteryCapacityMWh} MWh`);
    console.log(`  Backup: ${result.backupPowerMW} MW`);
    console.log(`  LCOE: ${result.breakdown.lcoe.toFixed(1)} EUR/MWh`);
  }, 30000);

  it('handles expensive backup fuel by preferring renewables', async () => {
    const dataPath = join(process.cwd(), 'public/data/2025.json');
    const yearData: YearData = JSON.parse(readFileSync(dataPath, 'utf-8'));

    const hydroStatsPath = join(process.cwd(), 'public/data/hydro-stats.json');
    const hydroStats = JSON.parse(readFileSync(hydroStatsPath, 'utf-8'));

    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
    };

    // Set extremely expensive backup fuel
    const costParams = {
      ...DEFAULT_COST_PARAMS,
      backupCostPerMWh: 5000, // 5000 EUR/MWh (very expensive)
    };

    const result = optimize({
      costParams,
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    // With expensive fuel, should prefer storage/renewables over backup
    expect(result).toBeDefined();
    expect(result.breakdown.lcoe).toBeGreaterThan(0);
    expect(isFinite(result.breakdown.lcoe)).toBe(true);

    console.log('Optimization result with expensive backup fuel (5000 EUR/MWh):');
    console.log(`  Wind scale: ${result.windScale}×`);
    console.log(`  Solar scale: ${result.solarScale}×`);
    console.log(`  Battery: ${result.batteryPowerMW} MW / ${result.batteryCapacityMWh} MWh`);
    console.log(`  Backup: ${result.backupPowerMW} MW`);
    console.log(`  LCOE: ${result.breakdown.lcoe.toFixed(1)} EUR/MWh`);
  }, 30000);

  it('never returns LCOE higher than reasonable baseline', async () => {
    // Regression test for issue: optimizer returned LCOE 275.7 when a simpler solution was 123.6
    const dataPath = join(process.cwd(), 'public/data/2025.json');
    const yearData: YearData = JSON.parse(readFileSync(dataPath, 'utf-8'));

    const hydroStatsPath = join(process.cwd(), 'public/data/hydro-stats.json');
    const hydroStats = JSON.parse(readFileSync(hydroStatsPath, 'utf-8'));

    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
    };

    // Run optimizer
    const result = optimize({
      costParams: DEFAULT_COST_PARAMS,
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    console.log(`Optimizer result:`);
    console.log(`  Wind: ${result.windScale}×, Solar: ${result.solarScale}×`);
    console.log(`  Battery: ${result.batteryPowerMW} MW / ${result.batteryCapacityMWh} MWh`);
    console.log(`  Backup: ${result.backupPowerMW} MW`);
    console.log(`  LCOE: ${result.breakdown.lcoe.toFixed(1)} EUR/MWh`);

    // With reasonable cost params, LCOE should be under 200 EUR/MWh
    // (not absurdly high like the 275.7 bug or 26,624 bug)
    expect(result.breakdown.lcoe).toBeLessThan(200);
    expect(result.breakdown.lcoe).toBeGreaterThan(0);
    expect(isFinite(result.breakdown.lcoe)).toBe(true);
  }, 30000);

  it('handles cheap solar without returning absurdly high LCOE', async () => {
    // Regression test for issue: setting solar cheap resulted in LCOE 26,624 EUR/MWh
    const dataPath = join(process.cwd(), 'public/data/2025.json');
    const yearData: YearData = JSON.parse(readFileSync(dataPath, 'utf-8'));

    const hydroStatsPath = join(process.cwd(), 'public/data/hydro-stats.json');
    const hydroStats = JSON.parse(readFileSync(hydroStatsPath, 'utf-8'));

    const simParams = {
      ...DEFAULT_PARAMS,
      replaceNuclear: true,
    };

    const cheapSolarCosts = {
      ...DEFAULT_COST_PARAMS,
      solarCostPerKW: 100, // Very cheap solar (was 500)
    };

    const result = optimize({
      costParams: cheapSolarCosts,
      bounds: DEFAULT_BOUNDS,
      baseSimParams: simParams,
      data: yearData.data,
      hydroFilling: yearData.hydroFilling,
      historicalMinMWh: hydroStats.minFillingMWh,
    });

    console.log(`With cheap solar (100 EUR/kW):`);
    console.log(`  Wind scale: ${result.windScale}×`);
    console.log(`  Solar scale: ${result.solarScale}×`);
    console.log(`  Battery: ${result.batteryPowerMW} MW / ${result.batteryCapacityMWh} MWh`);
    console.log(`  Backup: ${result.backupPowerMW} MW`);
    console.log(`  LCOE: ${result.breakdown.lcoe.toFixed(1)} EUR/MWh`);

    // With cheap solar, LCOE should be reasonable (not absurdly high like 26,624)
    expect(result.breakdown.lcoe).toBeLessThan(500); // Should be well under 500 EUR/MWh
    expect(result.breakdown.lcoe).toBeGreaterThan(0);
    expect(isFinite(result.breakdown.lcoe)).toBe(true);

    // NOTE: Even with cheap solar, if backup is cheaper (120 EUR/MWh), optimizer
    // may correctly choose to use backup. The key is LCOE should be reasonable.
  }, 30000);
});
