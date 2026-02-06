import { useState, useMemo, useEffect, useCallback } from 'react';
import { YearSelector } from './components/YearSelector';
import { EnergyChart } from './components/EnergyChart';
import { StorageLevelChart } from './components/StorageLevelChart';
import { LoadingSpinner } from './components/LoadingSpinner';
import { SimulatorToggle, SimulatorPanel } from './components/SimulatorPanel';
import { useYearData } from './hooks/useYearData';
import { useHydroStats } from './hooks/useHydroStats';
import { simulate } from './lib/simulate';
import { DEFAULT_PARAMS } from './types/simulator';
import type { SimulatorParams } from './types/simulator';

// --- URL hash state encoding/decoding ---

interface AppState {
  year: number;
  simOpen: boolean;
  simParams: SimulatorParams;
}

const BOOL_KEYS: (keyof SimulatorParams)[] = [
  'replaceCoal', 'replaceGas', 'replaceNuclear', 'replaceImport',
];
const NUM_KEYS: (keyof SimulatorParams)[] = [
  'windScale', 'solarScale',
  'batteryPowerMW', 'batteryCapacityMWh',
  'backupPowerMW', 'backupCapacityMWh',
  'hydroPowerMW', 'hydroCapacityGWh',
  'hydroPumpPowerMW', 'hydroPumpEfficiency',
];
const NULLABLE_NUM_KEYS: (keyof SimulatorParams)[] = ['hydroInitialSocPct'];
const NULLABLE_STR_KEYS: (keyof SimulatorParams)[] = ['simStartDate', 'simEndDate'];

function stateToHash(state: AppState): string {
  const p = new URLSearchParams();
  p.set('y', String(state.year));
  if (state.simOpen) p.set('sim', '1');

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

function hashToState(): AppState {
  const hash = window.location.hash.slice(1);
  if (!hash) {
    const dates = defaultDatesForYear(2025);
    return { year: 2025, simOpen: true, simParams: { ...DEFAULT_PARAMS, ...dates } };
  }

  const p = new URLSearchParams(hash);
  const year = p.has('y') ? Number(p.get('y')) : 2025;
  const simOpen = p.get('sim') === '1';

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

  return { year, simOpen, simParams };
}

// --- App ---

export function App() {
  const [initial] = useState(hashToState);
  const [year, setYear] = useState(initial.year);
  const [simOpen, setSimOpen] = useState(initial.simOpen);
  const [simParams, setSimParams] = useState<SimulatorParams>(initial.simParams);
  const { data, loading, error } = useYearData(year);
  const hydroStats = useHydroStats();

  const historicalMinMWh = hydroStats?.minFillingMWh ?? 0;

  // Sync state → URL hash
  const updateHash = useCallback(() => {
    const hash = stateToHash({ year, simOpen, simParams });
    const newUrl = `${window.location.pathname}#${hash}`;
    if (window.location.hash.slice(1) !== hash) {
      window.history.replaceState(null, '', newUrl);
    }
  }, [year, simOpen, simParams]);

  useEffect(() => {
    updateHash();
  }, [updateHash]);

  // Run simulation at App level so both charts share the result
  const simResult = useMemo(() => {
    if (!simOpen || !data) return null;
    return simulate(data.data, simParams, data.hydroFilling, historicalMinMWh);
  }, [simOpen, data, simParams, historicalMinMWh]);

  const handleYearChange = useCallback((y: number) => {
    setYear(y);
    setSimParams((prev) => ({ ...prev, ...defaultDatesForYear(y) }));
  }, []);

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
          {data && !loading && (
            <>
              <EnergyChart
                data={data.data}
                year={year}
                onYearChange={handleYearChange}
                simParams={simOpen ? simParams : undefined}
                simResult={simResult}
              />
              {simResult && (
                <StorageLevelChart
                  simHours={simResult.hours}
                  hydroFilling={data.hydroFilling}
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
          />
        )}
      </div>
    </div>
  );
}
