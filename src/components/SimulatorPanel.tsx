import { useState, useCallback, useMemo } from 'react';
import type { SimulatorParams } from '../types/simulator';
import type { CostParams, CostBreakdown } from '../types/optimizer';
import type { HydroStats } from '../types';
import type { OptimizerProgress, OptimizerResult, OptimizerStatus } from '../hooks/useOptimizer';
import type { SimStats } from '../lib/simulate';
import { computeTotalCost } from '../lib/optimizer';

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

function buildLcoeTooltip(cost: CostBreakdown, stats: SimStats, costParams: CostParams, simHours: number): string {
  const simYears = Math.max(1, simHours / 8760);
  const served = Math.max(0, stats.totalDemandMWh - stats.totalUnmetMWh);
  const totalCapex = cost.solarCapex + cost.windCapex + cost.batteryCapex + cost.batteryPowerCapex + cost.backupCapex;
  const totalOpex = cost.backupOpex + cost.solarOpex + cost.windOpex + cost.batteryOpex + cost.vollCost;
  const totalRevenue = cost.exportRevenue + cost.capacityRevenue;
  const totalGeneration = stats.totalDemandMWh - stats.totalUnmetMWh + stats.totalCurtailedMWh;
  const curtailPct = totalGeneration > 0 ? (stats.totalCurtailedMWh / totalGeneration * 100) : 0;
  const servedPct = stats.totalDemandMWh > 0 ? (served / stats.totalDemandMWh * 100) : 0;

  const lines: string[] = [
    `=== LCOE Report ===`,
    ``,
  ];

  // CAPEX section
  lines.push(`CAPEX (one-time):`);
  if (cost.solarCapex > 0) lines.push(`  Solar:           EUR ${formatCost(cost.solarCapex)}`);
  if (cost.windCapex > 0) lines.push(`  Wind:            EUR ${formatCost(cost.windCapex)}`);
  if (cost.batteryCapex > 0) lines.push(`  Battery Energy:  EUR ${formatCost(cost.batteryCapex)}`);
  if (cost.batteryPowerCapex > 0) lines.push(`  Battery Power:   EUR ${formatCost(cost.batteryPowerCapex)}`);
  if (cost.backupCapex > 0) lines.push(`  Gas Turbine:     EUR ${formatCost(cost.backupCapex)}`);
  lines.push(`  Total CAPEX:     EUR ${formatCost(totalCapex)}`);

  // OPEX section
  const annualBackupFuel = stats.totalBackupMWh / simYears;
  const annualCurtailed = stats.totalCurtailedMWh / simYears;

  if (totalOpex > 0) {
    lines.push(``);
    lines.push(`Annual OPEX (x${costParams.amortizationYears} years):`);
    if (cost.solarOpex > 0) lines.push(`  Solar O&M:       EUR ${formatCost(cost.solarOpex / costParams.amortizationYears)}/yr`);
    if (cost.windOpex > 0) lines.push(`  Wind O&M:        EUR ${formatCost(cost.windOpex / costParams.amortizationYears)}/yr`);
    if (cost.batteryOpex > 0) lines.push(`  Battery O&M:     EUR ${formatCost(cost.batteryOpex / costParams.amortizationYears)}/yr`);
    if (cost.backupOpex > 0) lines.push(`  Backup Fuel:     EUR ${formatCost(cost.backupOpex / costParams.amortizationYears)}/yr (${formatGWh(annualBackupFuel)} @ ${costParams.backupCostPerMWh} EUR/MWh)`);
    if (cost.vollCost > 0) lines.push(`  VOLL Penalty:    EUR ${formatCost(cost.vollCost / costParams.amortizationYears)}/yr`);
    lines.push(`  Total Lifetime:  EUR ${formatCost(totalOpex)}`);
  }

  // Revenue section
  if (totalRevenue > 0) {
    lines.push(``);
    lines.push(`Revenue (x${costParams.amortizationYears} years):`);
    if (cost.exportRevenue > 0) lines.push(`  Export:          EUR ${formatCost(cost.exportRevenue / costParams.amortizationYears)}/yr (${formatGWh(annualCurtailed)} @ ${costParams.exportPricePerMWh} EUR/MWh)`);
    if (cost.capacityRevenue > 0) lines.push(`  Capacity Pay:    EUR ${formatCost(cost.capacityRevenue / costParams.amortizationYears)}/yr`);
    lines.push(`  Total Lifetime:  EUR ${formatCost(totalRevenue)}`);
  }

  // Summary
  lines.push(``);
  lines.push(`Summary:`);
  lines.push(`  Total Lifetime Cost: EUR ${formatCost(cost.totalCost)}`);
  lines.push(`  Demand:          ${formatGWh(stats.totalDemandMWh / simYears)}/yr`);
  lines.push(`  Served:          ${formatGWh(served / simYears)}/yr (${servedPct.toFixed(1)}%)`);
  if (stats.totalCurtailedMWh > 0) {
    lines.push(`  Curtailed:       ${formatGWh(stats.totalCurtailedMWh / simYears)}/yr (${curtailPct.toFixed(1)}% of generation)`);
  }
  lines.push(`  LCOE:            ${cost.lcoe.toFixed(1)} EUR/MWh`);

  return lines.join('\n');
}

function CostBreakdownDisplay({ breakdown, params, costParams }: { breakdown: CostBreakdown; params?: SimulatorParams; costParams?: CostParams }) {
  const items = [
    { label: 'Solar CAPEX', value: breakdown.solarCapex,
      capacity: params && costParams ? `${formatGW(params.solarScale * costParams.installedSolarMW)}` : undefined },
    { label: 'Wind CAPEX', value: breakdown.windCapex,
      capacity: params && costParams ? `${formatGW(params.windScale * costParams.installedWindMW)}` : undefined },
    { label: 'Battery CAPEX', value: breakdown.batteryCapex,
      capacity: params && costParams ? `${formatGWh(Math.max(0, params.batteryCapacityMWh - costParams.existingBatteryMWh))} new` : undefined },
    { label: 'Battery Power CAPEX', value: breakdown.batteryPowerCapex,
      capacity: params ? `${formatGW(params.batteryPowerMW)}` : undefined },
    { label: 'Battery O&M', value: breakdown.batteryOpex },
    { label: 'Gas Turbine CAPEX', value: breakdown.backupCapex,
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

  const systemCost = useMemo(() => {
    if (!simResult) return null;
    return computeTotalCost(
      params, costParams,
      simResult.stats.totalBackupMWh, simResult.stats.totalCurtailedMWh,
      simResult.stats.totalUnmetMWh, simResult.stats.totalDemandMWh,
      simResult.hours.length,
    );
  }, [params, costParams, simResult]);

  const lcoeTooltip = useMemo(() => {
    if (!systemCost || !simResult) return '';
    return buildLcoeTooltip(systemCost, simResult.stats, costParams, simResult.hours.length);
  }, [systemCost, simResult, costParams]);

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
            title="Initial state of charge"
          >
            {initOpen ? '\u2715' : '\u2699'}
          </button>
        </div>
        <p className="sim-hint">Starting state of charge for storage</p>

        {initOpen && (
          <div className="sim-cost-settings">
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
              label="Wind CAPEX"
              value={costParams.windCostPerKW}
              unit="EUR/kW"
              onChange={(v) => updateCost({ windCostPerKW: v })}
              min={0}
              step={50}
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
              label="VOLL Penalty"
              value={costParams.vollPerMWh}
              unit="EUR/MWh"
              onChange={(v) => updateCost({ vollPerMWh: v })}
              min={0}
              step={1000}
            />
            <NumberInput
              label="Capacity Payment"
              value={costParams.capacityPaymentPerKWYear}
              unit="EUR/kW/yr"
              onChange={(v) => updateCost({ capacityPaymentPerKWYear: v })}
              min={0}
              step={5}
            />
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
          </div>
        )}

        {systemCost && (
          <div className="sim-system-cost">
            <div className="sim-optimizer-total">CAPEX: EUR {formatCost(systemCost.solarCapex + systemCost.windCapex + systemCost.batteryCapex + systemCost.batteryPowerCapex + systemCost.backupCapex)}</div>
            {systemCost.lcoe > 0 && (
              <div className="sim-optimizer-total" title={lcoeTooltip} style={{ cursor: 'help' }}>LCOE: {systemCost.lcoe.toFixed(1)} EUR/MWh</div>
            )}
            <CostBreakdownDisplay breakdown={systemCost} params={params} costParams={costParams} />
          </div>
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
              <div className="sim-optimizer-total">CAPEX: EUR {formatCost(optimizerResult.breakdown.solarCapex + optimizerResult.breakdown.windCapex + optimizerResult.breakdown.batteryCapex + optimizerResult.breakdown.batteryPowerCapex + optimizerResult.breakdown.backupCapex)}</div>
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
