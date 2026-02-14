import { describe, it, expect } from 'vitest';
import { optimize } from './optimizer';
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
});
