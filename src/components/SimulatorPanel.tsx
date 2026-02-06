import { useCallback } from 'react';
import type { SimulatorParams } from '../types/simulator';
import type { HydroStats } from '../types';

interface ToggleProps {
  open: boolean;
  onToggle: () => void;
}

interface PanelProps {
  params: SimulatorParams;
  onChange: (params: SimulatorParams) => void;
  open: boolean;
  onToggle: () => void;
  hydroStats?: HydroStats | null;
  year: number;
}

function NumberInput({
  label,
  value,
  unit,
  onChange,
  min = 0,
  max,
  step = 1,
}: {
  label: string;
  value: number;
  unit: string;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <div className="sim-field">
      <label>{label}</label>
      <div className="sim-input-row">
        <input
          type="number"
          value={value}
          min={min}
          max={max}
          step={step}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <span className="sim-unit">{unit}</span>
      </div>
    </div>
  );
}

function Checkbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="sim-checkbox">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

export function SimulatorToggle({ open, onToggle }: ToggleProps) {
  return (
    <button className="sim-toggle" onClick={onToggle}>
      {open ? 'Hide Simulator' : 'Simulator'}
    </button>
  );
}

export function SimulatorPanel({ params, onChange, hydroStats, year }: PanelProps) {
  const update = useCallback(
    (patch: Partial<SimulatorParams>) => {
      onChange({ ...params, ...patch });
    },
    [params, onChange],
  );

  return (
    <div className="sim-panel">
      <h2>Simulator</h2>

      <section className="sim-section">
        <h3>Simulation Period</h3>
        <p className="sim-hint">Leave blank for full year</p>
        <div className="sim-field">
          <label>Start Date</label>
          <input
            type="date"
            className="sim-date-input"
            value={params.simStartDate ?? ''}
            min={`${year}-01-01`}
            max={params.simEndDate ?? `${year}-12-31`}
            onChange={(e) => update({ simStartDate: e.target.value || null })}
          />
        </div>
        <div className="sim-field">
          <label>End Date</label>
          <input
            type="date"
            className="sim-date-input"
            value={params.simEndDate ?? ''}
            min={params.simStartDate ?? `${year}-01-01`}
            max={`${year}-12-31`}
            onChange={(e) => update({ simEndDate: e.target.value || null })}
          />
        </div>
      </section>

      <section className="sim-section">
        <h3>Replace Sources</h3>
        <p className="sim-hint">Remove these from supply — the simulator will try to cover the gap</p>
        <Checkbox
          label="Coal (Lignite + Hard Coal)"
          checked={params.replaceCoal}
          onChange={(v) => update({ replaceCoal: v })}
        />
        <Checkbox
          label="Natural Gas"
          checked={params.replaceGas}
          onChange={(v) => update({ replaceGas: v })}
        />
        <Checkbox
          label="Nuclear"
          checked={params.replaceNuclear}
          onChange={(v) => update({ replaceNuclear: v })}
        />
        <Checkbox
          label="Import / Other"
          checked={params.replaceImport}
          onChange={(v) => update({ replaceImport: v })}
        />
      </section>

      <section className="sim-section">
        <h3>Scale Renewables</h3>
        <p className="sim-hint">Multiply current capacity (1x = as-is)</p>
        <NumberInput
          label="Wind"
          value={params.windScale}
          unit="x"
          onChange={(v) => update({ windScale: v })}
          min={0}
          max={50}
          step={0.5}
        />
        <NumberInput
          label="Solar"
          value={params.solarScale}
          unit="x"
          onChange={(v) => update({ solarScale: v })}
          min={0}
          max={50}
          step={0.5}
        />
      </section>

      <section className="sim-section">
        <h3>Battery Storage</h3>
        <NumberInput
          label="Power"
          value={params.batteryPowerMW}
          unit="MW"
          onChange={(v) => update({ batteryPowerMW: v })}
        />
        <NumberInput
          label="Capacity"
          value={params.batteryCapacityMWh}
          unit="MWh"
          onChange={(v) => update({ batteryCapacityMWh: v })}
        />
        <p className="sim-hint">Round-trip efficiency: 90%</p>
      </section>

      <section className="sim-section">
        <h3>Backup Generator</h3>
        <NumberInput
          label="Power"
          value={params.backupPowerMW}
          unit="MW"
          onChange={(v) => update({ backupPowerMW: v })}
        />
        <NumberInput
          label="Capacity"
          value={params.backupCapacityMWh}
          unit="MWh"
          onChange={(v) => update({ backupCapacityMWh: v })}
        />
      </section>

      <section className="sim-section">
        <h3>Hydro Reservoir</h3>
        {hydroStats && (
          <p className="sim-hint">
            Historical filling range: {Math.round(hydroStats.minFillingMWh / 1000)}–{Math.round(hydroStats.maxFillingMWh / 1000)} GWh
            (effective capacity: {Math.round((hydroStats.maxFillingMWh - hydroStats.minFillingMWh) / 1000)} GWh)
          </p>
        )}
        <NumberInput
          label="Discharge Power"
          value={params.hydroPowerMW}
          unit="MW"
          onChange={(v) => update({ hydroPowerMW: v })}
        />
        <NumberInput
          label="Capacity"
          value={params.hydroCapacityGWh}
          unit="GWh"
          onChange={(v) => update({ hydroCapacityGWh: v })}
        />
        <div className="sim-field">
          <label>Initial SOC</label>
          <div className="sim-input-row">
            <input
              type="number"
              value={params.hydroInitialSocPct ?? ''}
              placeholder="auto"
              min={0}
              max={100}
              step={1}
              onChange={(e) => update({ hydroInitialSocPct: e.target.value === '' ? null : Number(e.target.value) })}
            />
            <span className="sim-unit">%</span>
          </div>
          <p className="sim-hint">
            {params.hydroInitialSocPct === null
              ? 'Using actual filling level from ENTSO-E data'
              : 'Manual override'}{' '}
            {params.hydroInitialSocPct !== null && (
              <button className="sim-link-btn" onClick={() => update({ hydroInitialSocPct: null })}>
                Reset to auto
              </button>
            )}
          </p>
        </div>

        <h4>Pumped Storage</h4>
        <p className="sim-hint">Charge hydro from excess generation (0 = disabled)</p>
        <NumberInput
          label="Pump Power"
          value={params.hydroPumpPowerMW}
          unit="MW"
          onChange={(v) => update({ hydroPumpPowerMW: v })}
        />
        <NumberInput
          label="Pump Efficiency"
          value={Math.round(params.hydroPumpEfficiency * 100)}
          unit="%"
          onChange={(v) => update({ hydroPumpEfficiency: v / 100 })}
          min={50}
          max={100}
          step={1}
        />
      </section>
    </div>
  );
}
