import { useState, useMemo, useEffect, useCallback } from 'react';
import { YearSelector } from './components/YearSelector';
import { EnergyChart } from './components/EnergyChart';
import { StorageLevelChart } from './components/StorageLevelChart';
import { LoadingSpinner } from './components/LoadingSpinner';
import { SimulatorToggle, SimulatorPanel } from './components/SimulatorPanel';
import { useYearData } from './hooks/useYearData';
import { useMultiYearData } from './hooks/useMultiYearData';
import { useHydroStats } from './hooks/useHydroStats';
import { useOptimizer } from './hooks/useOptimizer';
import { simulate } from './lib/simulate';
import { DEFAULT_PARAMS } from './types/simulator';
import { DEFAULT_COST_PARAMS, DEFAULT_BOUNDS } from './types/optimizer';
import type { SimulatorParams } from './types/simulator';
import type { CostParams } from './types/optimizer';


// --- URL hash state encoding/decoding ---

type ViewMode = 'day' | 'week' | 'month';

interface ChartView {
  mode: ViewMode;
  month: number;
  week: number;
  day: string;
  hiddenTraces: string[];
}

interface AppState {
  year: number;
  simOpen: boolean;
  simParams: SimulatorParams;
  chartView: ChartView;
  costParams: CostParams;
}

const BOOL_KEYS: (keyof SimulatorParams)[] = [
  'replaceCoal', 'replaceGas', 'replaceNuclear', 'replaceImport',
];
const NUM_KEYS: (keyof SimulatorParams)[] = [
  'windScale', 'solarScale',
  'batteryPowerMW', 'batteryCapacityMWh',
  'backupPowerMW',
  'hydroPowerMW', 'hydroCapacityGWh',
  'hydroPumpPowerMW', 'hydroPumpEfficiency',
  'exportCapacityMW',
];
const NULLABLE_NUM_KEYS: (keyof SimulatorParams)[] = ['hydroInitialSocPct', 'batteryInitialSocPct'];
const NULLABLE_STR_KEYS: (keyof SimulatorParams)[] = ['simStartDate', 'simEndDate'];

const COST_NUM_KEYS: (keyof CostParams)[] = [
  'solarCostPerKW', 'windCostPerKW',
  'batteryCostPerKWh', 'backupCapexPerKW', 'backupCostPerMWh',
  'amortizationYears', 'existingBatteryMWh', 'exportPricePerMWh',
  'installedSolarMW', 'installedWindMW',
];

function stateToHash(state: AppState): string {
  const p = new URLSearchParams();
  p.set('y', String(state.year));
  if (state.simOpen) p.set('sim', '1');

  // Chart view params (only non-defaults)
  const cv = state.chartView;
  if (cv.mode !== 'month') p.set('view', cv.mode);
  if (cv.mode === 'month' && cv.month !== 0) p.set('m', String(cv.month));
  if (cv.mode === 'week' && cv.week !== 0) p.set('w', String(cv.week));
  if (cv.mode === 'day') p.set('d', cv.day);
  if (cv.hiddenTraces.length > 0) p.set('hidden', cv.hiddenTraces.join(','));

  const sp = state.simParams;
  const def = DEFAULT_PARAMS;

  for (const k of BOOL_KEYS) {
    if (sp[k] !== def[k]) p.set(k, sp[k] ? '1' : '0');
  }
  for (const k of NUM_KEYS) {
    if (sp[k] !== def[k]) p.set(k, String(sp[k]));
  }
  for (const k of NULLABLE_NUM_KEYS) {
    const v = sp[k] as number | null;
    if (v !== (def[k] as number | null)) {
      p.set(k, v === null ? '' : String(v));
    }
  }
  for (const k of NULLABLE_STR_KEYS) {
    const v = sp[k] as string | null;
    if (v !== (def[k] as string | null)) {
      p.set(k, v ?? '');
    }
  }

  // Cost params (only non-defaults)
  const cp = state.costParams;
  const cdef = DEFAULT_COST_PARAMS;
  for (const k of COST_NUM_KEYS) {
    if (cp[k] !== cdef[k]) p.set(k, String(cp[k]));
  }

  return p.toString();
}

function defaultDatesForYear(year: number): { simStartDate: string; simEndDate: string } {
  const now = new Date();
  const currentYear = now.getFullYear();
  return {
    simStartDate: `${year}-01-01`,
    simEndDate: year === currentYear
      ? now.toISOString().slice(0, 10)
      : `${year}-12-31`,
  };
}

function defaultChartView(year: number): ChartView {
  return { mode: 'month', month: 0, week: 0, day: `${year}-01-01`, hiddenTraces: [] };
}

function hashToState(): AppState {
  const hash = window.location.hash.slice(1);
  if (!hash) {
    const dates = defaultDatesForYear(2025);
    return {
      year: 2025, simOpen: true,
      simParams: { ...DEFAULT_PARAMS, ...dates },
      chartView: defaultChartView(2025),
      costParams: { ...DEFAULT_COST_PARAMS },
    };
  }

  const p = new URLSearchParams(hash);
  const year = p.has('y') ? Number(p.get('y')) : 2025;
  const simOpen = p.get('sim') === '1';

  // Chart view
  const chartView = defaultChartView(year);
  const viewParam = p.get('view');
  if (viewParam === 'day' || viewParam === 'week') chartView.mode = viewParam;
  if (p.has('m')) chartView.month = Number(p.get('m')) || 0;
  if (p.has('w')) chartView.week = Number(p.get('w')) || 0;
  if (p.has('d')) chartView.day = p.get('d')!;
  if (p.has('hidden')) chartView.hiddenTraces = p.get('hidden')!.split(',').filter(Boolean);

  const simParams = { ...DEFAULT_PARAMS };

  for (const k of BOOL_KEYS) {
    if (p.has(k)) (simParams as Record<string, unknown>)[k] = p.get(k) === '1';
  }
  for (const k of NUM_KEYS) {
    if (p.has(k)) {
      const v = Number(p.get(k));
      if (!isNaN(v)) (simParams as Record<string, unknown>)[k] = v;
    }
  }
  for (const k of NULLABLE_NUM_KEYS) {
    if (p.has(k)) {
      const raw = p.get(k);
      (simParams as Record<string, unknown>)[k] = raw === '' ? null : Number(raw);
    }
  }
  for (const k of NULLABLE_STR_KEYS) {
    if (p.has(k)) {
      const raw = p.get(k);
      (simParams as Record<string, unknown>)[k] = raw === '' ? null : raw;
    }
  }

  // Populate date range if not set from URL
  if (simParams.simStartDate === null || simParams.simEndDate === null) {
    const dates = defaultDatesForYear(year);
    if (simParams.simStartDate === null) simParams.simStartDate = dates.simStartDate;
    if (simParams.simEndDate === null) simParams.simEndDate = dates.simEndDate;
  }

  // Cost params
  const costParams = { ...DEFAULT_COST_PARAMS };
  for (const k of COST_NUM_KEYS) {
    if (p.has(k)) {
      const v = Number(p.get(k));
      if (!isNaN(v)) (costParams as Record<string, unknown>)[k] = v;
    }
  }

  return { year, simOpen, simParams, chartView, costParams };
}

// --- App ---

export function App() {
  const [initial] = useState(hashToState);
  const [year, setYear] = useState(initial.year);
  const [simOpen, setSimOpen] = useState(initial.simOpen);
  const [simParams, setSimParams] = useState<SimulatorParams>(initial.simParams);
  const [chartView, setChartView] = useState<ChartView>(initial.chartView);
  const [costParams, setCostParams] = useState<CostParams>(initial.costParams);
  const { data: yearData, loading, error } = useYearData(year);
  const {
    data: simData,
    hydroFilling: simHydroFilling,
    error: simError,
  } = useMultiYearData(simParams.simStartDate, simParams.simEndDate);
  const hydroStats = useHydroStats();
  const optimizer = useOptimizer();

  const historicalMinMWh = hydroStats?.minFillingMWh ?? 0;

  // Sync state → URL hash
  const updateHash = useCallback(() => {
    const hash = stateToHash({ year, simOpen, simParams, chartView, costParams });
    const newUrl = `${window.location.pathname}#${hash}`;
    if (window.location.hash.slice(1) !== hash) {
      window.history.replaceState(null, '', newUrl);
    }
  }, [year, simOpen, simParams, chartView, costParams]);

  useEffect(() => {
    updateHash();
  }, [updateHash]);

  // Run simulation at App level so both charts share the result
  const simResult = useMemo(() => {
    if (!simOpen || !simData || simData.length === 0) return null;
    return simulate(simData, simParams, simHydroFilling, historicalMinMWh);
  }, [simOpen, simData, simParams, simHydroFilling, historicalMinMWh]);

  const handleYearChange = useCallback((y: number) => {
    setYear(y);
    // Year selector only changes chart view, does not affect simulation date range
  }, []);

  const handleOptimize = useCallback(() => {
    if (!simData || simData.length === 0) return;
    optimizer.run(
      costParams,
      DEFAULT_BOUNDS,
      simParams,
      simData,
      simHydroFilling,
      historicalMinMWh,
    );
  }, [costParams, simParams, simData, simHydroFilling, historicalMinMWh, optimizer]);

  const handleApplyResult = useCallback(() => {
    if (!optimizer.result) return;
    setSimParams((prev) => ({
      ...prev,
      windScale: optimizer.result!.windScale,
      solarScale: optimizer.result!.solarScale,
      batteryPowerMW: optimizer.result!.batteryPowerMW,
      batteryCapacityMWh: optimizer.result!.batteryCapacityMWh,
      backupPowerMW: optimizer.result!.backupPowerMW,
    }));
  }, [optimizer.result]);

  return (
    <div className="app">
      <header>
        <h1>Bulgaria Energy Data</h1>
        <div className="header-controls">
          <YearSelector year={year} onChange={handleYearChange} />
          <SimulatorToggle open={simOpen} onToggle={() => setSimOpen(!simOpen)} />
        </div>
      </header>
      <div className="main-layout">
        <main>
          {loading && <LoadingSpinner />}
          {error && <div className="error">{error}</div>}
          {simError && <div className="error">{simError}</div>}
          {yearData && !loading && (
            <>
              <EnergyChart
                data={yearData.data}
                year={year}
                onYearChange={handleYearChange}
                simParams={simOpen ? simParams : undefined}
                costParams={simOpen ? costParams : undefined}
                simResult={simResult}
                chartView={chartView}
                onChartViewChange={setChartView}
              />
              {simResult && (
                <StorageLevelChart
                  simHours={simResult.hours}
                  hydroFilling={yearData.hydroFilling}
                  hydroCapacityGWh={simParams.hydroCapacityGWh}
                  batteryCapacityMWh={simParams.batteryCapacityMWh}
                  historicalMinMWh={historicalMinMWh}
                />
              )}
            </>
          )}
        </main>
        {simOpen && (
          <SimulatorPanel
            params={simParams}
            onChange={setSimParams}
            open={simOpen}
            onToggle={() => setSimOpen(false)}
            hydroStats={hydroStats}
            year={year}
            costParams={costParams}
            onCostParamsChange={setCostParams}
            onOptimize={handleOptimize}
            onApplyResult={handleApplyResult}
            onCancelOptimize={optimizer.cancel}
            optimizerStatus={optimizer.status}
            optimizerProgress={optimizer.progress}
            optimizerResult={optimizer.result}
            optimizerError={optimizer.error}
            simResult={simResult}
          />
        )}
      </div>
    </div>
  );
}
