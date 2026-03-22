import { useState, useCallback, useMemo } from 'react';
import type { SimulatorParams } from '../types/simulator';
import type { CostParams, CostBreakdown } from '../types/optimizer';
import { DEFAULT_COST_PARAMS } from '../types/optimizer';
import type { HydroStats } from '../types';
import type { OptimizerProgress, OptimizerResult, OptimizerStatus } from '../hooks/useOptimizer';
import type { SimStats } from '../lib/simulate';
import { computeTotalCost } from '../lib/optimizer';
import { LCOEReport } from './LCOEReport';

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
  costParams: CostParams;
  onCostParamsChange: (costParams: CostParams) => void;
  onOptimize: () => void;
  onApplyResult: () => void;
  onCancelOptimize: () => void;
  optimizerStatus: OptimizerStatus;
  optimizerProgress: OptimizerProgress | null;
  optimizerResult: OptimizerResult | null;
  optimizerError: string | null;
  simResult: { hours: { length: number }; stats: SimStats } | null;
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

function formatCost(cost: number): string {
  if (cost >= 1e9) return (cost / 1e9).toFixed(2) + 'B';
  if (cost >= 1e6) return (cost / 1e6).toFixed(1) + 'M';
  return cost.toLocaleString(undefined, { maximumFractionDigits: 0 });
}

function formatGW(mw: number): string {
  if (mw >= 1000) return (mw / 1000).toFixed(1) + ' GW';
  return mw.toLocaleString(undefined, { maximumFractionDigits: 0 }) + ' MW';
}

function formatGWh(mwh: number): string {
  if (mwh >= 1000) return (mwh / 1000).toFixed(1) + ' GWh';
  return mwh.toLocaleString(undefined, { maximumFractionDigits: 0 }) + ' MWh';
}


function CostBreakdownDisplay({ breakdown, params, costParams }: { breakdown: CostBreakdown; params?: SimulatorParams; costParams?: CostParams }) {
  const items = [
    { label: 'Solar CAPEX', value: breakdown.solarCapexUpfront,
      capacity: params && costParams ? `${formatGW(Math.max(0, params.solarScale - 1) * costParams.installedSolarMW)} new` : undefined },
    { label: 'Wind CAPEX', value: breakdown.windCapexUpfront,
      capacity: params && costParams ? `${formatGW(Math.max(0, params.windScale - 1) * costParams.installedWindMW)} new` : undefined },
    { label: 'Battery CAPEX', value: breakdown.batteryCapexUpfront,
      capacity: params && costParams ? `${formatGWh(Math.max(0, params.batteryCapacityMWh - costParams.existingBatteryMWh))} new` : undefined },
    { label: 'Battery Power CAPEX', value: breakdown.batteryPowerCapexUpfront,
      capacity: params ? `${formatGW(params.batteryPowerMW)}` : undefined },
    { label: 'Battery O&M', value: breakdown.batteryOpex },
    { label: 'Gas Turbine CAPEX', value: breakdown.backupCapexUpfront,
      capacity: params ? `${formatGW(params.backupPowerMW)}` : undefined },
    { label: 'Export Revenue', value: -breakdown.exportRevenue },
    { label: 'Capacity Payments', value: -breakdown.capacityRevenue },
  ].filter((i) => i.value !== 0);

  return (
    <div className="sim-cost-breakdown">
      {items.map((item) => (
        <div key={item.label} className="sim-cost-row">
          <span>{item.label}{item.capacity && <span className="sim-hint"> ({item.capacity})</span>}</span>
          <span>{item.value < 0 ? '-' : ''}EUR {formatCost(Math.abs(item.value))}</span>
        </div>
      ))}
    </div>
  );
}

export function SimulatorToggle({ open, onToggle }: ToggleProps) {
  return (
    <button className="sim-toggle" onClick={onToggle}>
      {open ? 'Hide Simulator' : 'Simulator'}
    </button>
  );
}

export function SimulatorPanel({
  params, onChange, hydroStats, year,
  costParams, onCostParamsChange,
  onOptimize, onApplyResult, onCancelOptimize,
  optimizerStatus, optimizerProgress, optimizerResult, optimizerError,
  simResult,
}: PanelProps) {
  const [costOpen, setCostOpen] = useState(false);
  const [initOpen, setInitOpen] = useState(false);
  const [showLCOEReport, setShowLCOEReport] = useState(false);

  const systemCost = useMemo(() => {
    if (!simResult) return null;
    return computeTotalCost(
      params, costParams,
      simResult.stats.totalBackupMWh, simResult.stats.totalCurtailedMWh,
      simResult.stats.totalUnmetMWh, simResult.stats.totalDemandMWh,
      simResult.hours.length, simResult.stats.totalExportedMWh,
      simResult?.stats.totalReplacedSourcesMWh ?? 0,
    );
  }, [params, costParams, simResult]);


  const update = useCallback(
    (patch: Partial<SimulatorParams>) => {
      onChange({ ...params, ...patch });
    },
    [params, onChange],
  );

  const updateCost = useCallback(
    (patch: Partial<CostParams>) => {
      onCostParamsChange({ ...costParams, ...patch });
    },
    [costParams, onCostParamsChange],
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
      </section>

      <section className="sim-section">
        <div className="sim-section-header">
          <h3>Initial Conditions</h3>
          <button
            className="sim-gear-btn"
            onClick={() => setInitOpen(!initOpen)}
            title="Initial baseline capacities and state of charge"
          >
            {initOpen ? '\u2715' : '\u2699'}
          </button>
        </div>
        <p className="sim-hint">Baseline renewable capacities and starting state of charge for storage</p>

        {initOpen && (
          <div className="sim-cost-settings">
            <NumberInput
              label="Installed Solar"
              value={costParams.installedSolarMW}
              unit="MW"
              onChange={(v) => updateCost({ installedSolarMW: v })}
              min={0}
              step={100}
            />
            <NumberInput
              label="Installed Wind"
              value={costParams.installedWindMW}
              unit="MW"
              onChange={(v) => updateCost({ installedWindMW: v })}
              min={0}
              step={100}
            />
            <p className="sim-hint">Baseline capacities (scaled by multipliers above)</p>
            <div className="sim-field">
              <label>Battery SOC</label>
              <div className="sim-input-row">
                <input
                  type="number"
                  value={params.batteryInitialSocPct ?? ''}
                  placeholder="auto"
                  min={0}
                  max={100}
                  step={1}
                  onChange={(e) => update({ batteryInitialSocPct: e.target.value === '' ? null : Number(e.target.value) })}
                />
                <span className="sim-unit">%</span>
              </div>
              <p className="sim-hint">
                {params.batteryInitialSocPct === null
                  ? 'Auto: starts full (100%)'
                  : 'Manual override'}{' '}
                {params.batteryInitialSocPct !== null && (
                  <button className="sim-link-btn" onClick={() => update({ batteryInitialSocPct: null })}>
                    Reset to auto
                  </button>
                )}
              </p>
            </div>
            <div className="sim-field">
              <label>Hydro SOC</label>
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
          </div>
        )}
      </section>

      <section className="sim-section">
        <div className="sim-section-header">
          <h3>Cost Optimizer</h3>
          <button
            className="sim-gear-btn"
            onClick={() => setCostOpen(!costOpen)}
            title="Cost assumptions"
          >
            {costOpen ? '\u2715' : '\u2699'}
          </button>
        </div>
        <p className="sim-hint">
          Find cheapest mix of renewables + battery. Backup fills any gap at fuel cost.
        </p>

        {costOpen && (
          <div className="sim-cost-settings">
            <NumberInput
              label="Solar CAPEX"
              value={costParams.solarCostPerKW}
              unit="EUR/kW"
              onChange={(v) => updateCost({ solarCostPerKW: v })}
              min={0}
              step={50}
            />
            <NumberInput
              label="Solar O&M"
              value={costParams.solarOpexPerKWYear}
              unit="EUR/kW/yr"
              onChange={(v) => updateCost({ solarOpexPerKWYear: v })}
              min={0}
              step={1}
            />
            <NumberInput
              label="Wind CAPEX"
              value={costParams.windCostPerKW}
              unit="EUR/kW"
              onChange={(v) => updateCost({ windCostPerKW: v })}
              min={0}
              step={50}
            />
            <NumberInput
              label="Wind O&M"
              value={costParams.windOpexPerKWYear}
              unit="EUR/kW/yr"
              onChange={(v) => updateCost({ windOpexPerKWYear: v })}
              min={0}
              step={1}
            />
            <NumberInput
              label="Battery CAPEX"
              value={costParams.batteryCostPerKWh}
              unit="EUR/kWh"
              onChange={(v) => updateCost({ batteryCostPerKWh: v })}
              min={0}
              step={10}
            />
            <NumberInput
              label="Battery O&M"
              value={costParams.batteryOpexPerKWhYear}
              unit="EUR/kWh/yr"
              onChange={(v) => updateCost({ batteryOpexPerKWhYear: v })}
              min={0}
              step={1}
            />
            <NumberInput
              label="Battery Power CAPEX"
              value={costParams.batteryPowerCostPerKW}
              unit="EUR/kW"
              onChange={(v) => updateCost({ batteryPowerCostPerKW: v })}
              min={0}
              step={10}
            />
            <NumberInput
              label="Gas Turbine CAPEX"
              value={costParams.backupCapexPerKW}
              unit="EUR/kW"
              onChange={(v) => updateCost({ backupCapexPerKW: v })}
              min={0}
              step={50}
            />
            <NumberInput
              label="Backup Fuel"
              value={costParams.backupCostPerMWh}
              unit="EUR/MWh"
              onChange={(v) => updateCost({ backupCostPerMWh: v })}
              min={0}
              step={10}
            />
            <NumberInput
              label="Amortization"
              value={costParams.amortizationYears}
              unit="years"
              onChange={(v) => updateCost({ amortizationYears: v })}
              min={1}
              max={50}
              step={1}
            />
            <NumberInput
              label="Discount Rate"
              value={costParams.discountRate * 100}
              unit="%"
              onChange={(v) => updateCost({ discountRate: v / 100 })}
              min={0}
              max={20}
              step={0.5}
            />
            <NumberInput
              label="Existing Battery"
              value={costParams.existingBatteryMWh}
              unit="MWh"
              onChange={(v) => updateCost({ existingBatteryMWh: v })}
              min={0}
              step={1000}
            />
            <NumberInput
              label="Export Price"
              value={costParams.exportPricePerMWh}
              unit="EUR/MWh"
              onChange={(v) => updateCost({ exportPricePerMWh: v })}
              min={0}
              step={5}
            />
            <NumberInput
              label="Export Capacity"
              value={params.exportCapacityMW}
              unit="MW"
              onChange={(v) => update({ exportCapacityMW: v })}
              min={0}
              step={100}
            />
            <NumberInput
              label="Capacity Payment"
              value={costParams.capacityPaymentPerKWYear}
              unit="EUR/kW/yr"
              onChange={(v) => updateCost({ capacityPaymentPerKWYear: v })}
              min={0}
              step={5}
            />
            <button
              className="sim-reset-btn"
              onClick={() => onCostParamsChange(DEFAULT_COST_PARAMS)}
            >
              Reset to defaults
            </button>
          </div>
        )}

        {systemCost && simResult && (
          <div className="sim-system-cost">
            <div className="sim-optimizer-total">CAPEX: EUR {formatCost(systemCost.solarCapexUpfront + systemCost.windCapexUpfront + systemCost.batteryCapexUpfront + systemCost.batteryPowerCapexUpfront + systemCost.backupCapexUpfront)}</div>
            {systemCost.lcoe > 0 && (
              <div className="sim-optimizer-total">LCOE: {systemCost.lcoe.toFixed(1)} EUR/MWh</div>
            )}
            <CostBreakdownDisplay breakdown={systemCost} params={params} costParams={costParams} />
            <button className="sim-link-btn" onClick={() => setShowLCOEReport(true)}>
              View LCOE Report
            </button>
          </div>
        )}

        {showLCOEReport && simResult && (
          <LCOEReport
            simParams={params}
            costParams={costParams}
            stats={simResult.stats}
            simHours={simResult.hours.length}
            onClose={() => setShowLCOEReport(false)}
          />
        )}

        {optimizerStatus === 'running' ? (
          <div className="sim-optimizer-progress">
            <div className="sim-progress-bar">
              <div
                className="sim-progress-fill"
                style={{ width: `${optimizerProgress ? (optimizerProgress.iteration / optimizerProgress.totalIterations) * 100 : 0}%` }}
              />
            </div>
            <p className="sim-hint">
              {optimizerProgress
                ? `Step ${optimizerProgress.iteration}/${optimizerProgress.totalIterations} — Best: EUR ${formatCost(optimizerProgress.bestCost)}`
                : 'Starting...'}
            </p>
            {optimizerProgress?.bestConfig && (
              <div className="sim-optimizer-summary">
                <div>Wind: {optimizerProgress.bestConfig.windScale}x</div>
                <div>Solar: {optimizerProgress.bestConfig.solarScale}x</div>
                <div>Battery: {optimizerProgress.bestConfig.batteryPowerMW.toLocaleString()} MW / {optimizerProgress.bestConfig.batteryCapacityMWh.toLocaleString()} MWh</div>
              </div>
            )}
            <button className="sim-link-btn" onClick={onCancelOptimize}>Cancel</button>
          </div>
        ) : (
          <button className="sim-optimize-btn" onClick={onOptimize}>
            Find Optimal Configuration
          </button>
        )}

        {optimizerStatus === 'done' && optimizerResult && (
          <div className="sim-optimizer-result">
            <div className="sim-optimizer-summary">
              <div>Wind: {optimizerResult.windScale}x</div>
              <div>Solar: {optimizerResult.solarScale}x</div>
              <div>Battery: {optimizerResult.batteryPowerMW.toLocaleString()} MW / {optimizerResult.batteryCapacityMWh.toLocaleString()} MWh</div>
              <div>Backup: {optimizerResult.backupPowerMW.toLocaleString()} MW</div>
              <div className="sim-optimizer-total">CAPEX: EUR {formatCost(optimizerResult.breakdown.solarCapexUpfront + optimizerResult.breakdown.windCapexUpfront + optimizerResult.breakdown.batteryCapexUpfront + optimizerResult.breakdown.batteryPowerCapexUpfront + optimizerResult.breakdown.backupCapexUpfront)}</div>
              {optimizerResult.breakdown.lcoe > 0 && (
                <div className="sim-optimizer-total">LCOE: {optimizerResult.breakdown.lcoe.toFixed(1)} EUR/MWh</div>
              )}
            </div>
            <CostBreakdownDisplay
              breakdown={optimizerResult.breakdown}
              params={{ ...params, ...optimizerResult }}
              costParams={costParams}
            />
            <button className="sim-optimize-btn" onClick={onApplyResult}>
              Apply Result
            </button>
          </div>
        )}

        {optimizerStatus === 'error' && (
          <div className="sim-optimizer-error">
            <p className="sim-hint" style={{ color: '#e74c3c' }}>Error: {optimizerError}</p>
          </div>
        )}
      </section>
    </div>
  );
}
