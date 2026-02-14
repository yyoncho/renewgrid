import { useMemo, useState, useCallback, useEffect } from 'react';
import createPlotlyComponent from 'react-plotly.js/factory';
// @ts-expect-error no types for basic-dist-min
import Plotly from 'plotly.js-basic-dist-min';
import type { HourlyRecord } from '../types';
import { GENERATION_KEYS, GENERATION_COLORS, GENERATION_LABELS } from '../types';
import type { SimulatorParams } from '../types/simulator';
import type { SimHour, SimStats } from '../lib/simulate';
import type { CostParams, CostBreakdown } from '../types/optimizer';
import { computeTotalCost } from '../lib/optimizer';

const Plot = createPlotlyComponent(Plotly);

type ViewMode = 'day' | 'week' | 'month';

interface ChartView {
  mode: ViewMode;
  month: number;
  week: number;
  day: string;
}

interface Props {
  data: HourlyRecord[];
  year: number;
  onYearChange?: (year: number) => void;
  simParams?: SimulatorParams;
  costParams?: CostParams;
  simResult?: { hours: SimHour[]; stats: SimStats } | null;
  chartView: ChartView;
  onChartViewChange: (view: ChartView) => void;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function getWeeksInYear(year: number): number {
  const start = new Date(Date.UTC(year, 0, 1));
  const end = new Date(Date.UTC(year, 11, 31));
  const days = Math.ceil((end.getTime() - start.getTime()) / 86_400_000);
  return Math.ceil(days / 7);
}

const SHORT_MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function getWeekDateRange(year: number, weekIdx: number): { start: string; end: string } {
  const startOfYear = new Date(Date.UTC(year, 0, 1));
  const weekStart = new Date(startOfYear.getTime() + weekIdx * 7 * 86_400_000);
  const weekEnd = new Date(weekStart.getTime() + 6 * 86_400_000);
  // Clamp end to Dec 31
  const yearEnd = new Date(Date.UTC(year, 11, 31));
  const clampedEnd = weekEnd > yearEnd ? yearEnd : weekEnd;
  const fmtStart = `${weekStart.getUTCDate()} ${SHORT_MONTH_NAMES[weekStart.getUTCMonth()]}`;
  const fmtEnd = `${clampedEnd.getUTCDate()} ${SHORT_MONTH_NAMES[clampedEnd.getUTCMonth()]}`;
  return { start: fmtStart, end: fmtEnd };
}

function filterByPeriod<T extends { t: string }>(
  data: T[],
  mode: ViewMode,
  selectedMonth: number,
  selectedWeek: number,
  selectedDay: string,
): T[] {
  if (mode === 'month') {
    return data.filter((r) => new Date(r.t).getUTCMonth() === selectedMonth);
  }
  if (mode === 'week') {
    const year = new Date(data[0]?.t ?? Date.now()).getUTCFullYear();
    const startOfYear = new Date(Date.UTC(year, 0, 1));
    return data.filter((r) => {
      const d = new Date(r.t);
      const dayOfYear = Math.floor((d.getTime() - startOfYear.getTime()) / 86_400_000);
      return Math.floor(dayOfYear / 7) === selectedWeek;
    });
  }
  return data.filter((r) => r.t.startsWith(selectedDay));
}

const SIM_COLORS = {
  battery: '#00bcd4',
  hydro: '#0288d1',
  backup: '#ff5722',
};

function formatGWh(mwh: number): string {
  if (mwh >= 1000) return `${(mwh / 1000).toFixed(1)} GWh`;
  return `${Math.round(mwh)} MWh`;
}

export function EnergyChart({ data, year, onYearChange, simParams, costParams, simResult, chartView, onChartViewChange }: Props) {
  const mode = chartView.mode;
  const selectedMonth = chartView.month;
  const selectedWeek = chartView.week;
  const selectedDay = chartView.day;

  const setMode = useCallback((m: ViewMode) => onChartViewChange({ ...chartView, mode: m }), [chartView, onChartViewChange]);
  const setSelectedMonth = useCallback((v: number) => onChartViewChange({ ...chartView, month: v }), [chartView, onChartViewChange]);
  const setSelectedWeek = useCallback((v: number) => onChartViewChange({ ...chartView, week: v }), [chartView, onChartViewChange]);
  const setSelectedDay = useCallback((v: string) => onChartViewChange({ ...chartView, day: v }), [chartView, onChartViewChange]);

  const [fullscreen, setFullscreen] = useState(false);

  const [chartHeight, setChartHeight] = useState(550);

  useEffect(() => {
    if (!fullscreen) {
      setChartHeight(550);
      return;
    }
    const updateHeight = () => setChartHeight(window.innerHeight - 90);
    updateHeight();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', updateHeight);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', updateHeight);
    };
  }, [fullscreen]);

  const weeksInYear = useMemo(() => getWeeksInYear(year), [year]);

  const daysInMonth = useMemo(() => {
    const daysInMonthCount = new Date(Date.UTC(year, selectedMonth + 1, 0)).getUTCDate();
    return Array.from({ length: daysInMonthCount }, (_, i) => {
      const day = i + 1;
      return `${year}-${String(selectedMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    });
  }, [year, selectedMonth]);

  const filteredRaw = useMemo(
    () => filterByPeriod(data, mode, selectedMonth, selectedWeek, selectedDay),
    [data, mode, selectedMonth, selectedWeek, selectedDay],
  );

  const filteredSim = useMemo(() => {
    if (!simResult) return null;
    return filterByPeriod(simResult.hours, mode, selectedMonth, selectedWeek, selectedDay);
  }, [simResult, mode, selectedMonth, selectedWeek, selectedDay]);

  const handleModeChange = useCallback((newMode: ViewMode) => {
    setMode(newMode);
  }, [setMode]);

  // Filter generation keys to only those with non-zero data in the full dataset
  const activeKeys = useMemo(() => {
    return GENERATION_KEYS.filter((key) =>
      data.some((r) => (r[key] ?? 0) > 0),
    );
  }, [data]);

  // Always use raw data for the display period; merge sim data where it exists
  const xValues = filteredRaw.map((r) => r.t);
  const hoverFormat = mode === 'day' ? '%H:%M' : '%d %b %Y, %H:%M';

  // Build a lookup map: timestamp → SimHour
  const simMap = useMemo(() => {
    if (!filteredSim) return null;
    const map = new Map<string, SimHour>();
    for (const h of filteredSim) map.set(h.t, h);
    return map;
  }, [filteredSim]);

  const hasSim = simMap !== null && simMap.size > 0;

  const traces: Plotly.Data[] = [];

  // When simulating: battery discharge at the bottom of the positive stack
  if (hasSim) {
    traces.push({
      x: xValues,
      y: filteredRaw.map((r) => simMap!.get(r.t)?.batteryDischarge ?? 0),
      name: 'Battery Discharge',
      type: 'scatter' as const,
      mode: 'lines' as const,
      fill: 'tonexty',
      fillcolor: SIM_COLORS.battery,
      line: { width: 0.5, color: SIM_COLORS.battery },
      stackgroup: 'gen',
      hovertemplate: 'Battery Discharge: %{y:.0f} MW<extra></extra>',
    });
  }

  // Generation traces (only active keys)
  for (const key of activeKeys) {
    traces.push({
      x: xValues,
      y: filteredRaw.map((r) => {
        const sim = simMap?.get(r.t);
        return sim ? sim.generation[key] : (r[key] ?? 0);
      }),
      name: GENERATION_LABELS[key],
      type: 'scatter' as const,
      mode: 'lines' as const,
      fill: 'tonexty',
      fillcolor: GENERATION_COLORS[key],
      line: { width: 0.5, color: GENERATION_COLORS[key] },
      stackgroup: 'gen',
      hovertemplate: `${GENERATION_LABELS[key]}: %{y:.0f} MW<extra></extra>`,
    });
  }

  // Simulation-only positive traces (stacked on top of generation)
  if (hasSim) {
    traces.push({
      x: xValues,
      y: filteredRaw.map((r) => simMap!.get(r.t)?.hydroDispatch ?? 0),
      name: 'Hydro Dispatch',
      type: 'scatter' as const,
      mode: 'lines' as const,
      fill: 'tonexty',
      fillcolor: SIM_COLORS.hydro,
      line: { width: 0.5, color: SIM_COLORS.hydro },
      stackgroup: 'gen',
      hovertemplate: 'Hydro Dispatch: %{y:.0f} MW<extra></extra>',
    });

    traces.push({
      x: xValues,
      y: filteredRaw.map((r) => simMap!.get(r.t)?.backupGen ?? 0),
      name: 'Backup',
      type: 'scatter' as const,
      mode: 'lines' as const,
      fill: 'tonexty',
      fillcolor: SIM_COLORS.backup,
      line: { width: 0.5, color: SIM_COLORS.backup },
      stackgroup: 'gen',
      hovertemplate: 'Backup: %{y:.0f} MW<extra></extra>',
    });
  }

  // Demand line
  traces.push({
    x: xValues,
    y: filteredRaw.map((r) => {
      const sim = simMap?.get(r.t);
      return sim ? sim.demand : (r.demand ?? 0);
    }),
    name: 'Demand',
    type: 'scatter' as const,
    mode: 'lines' as const,
    line: { color: '#000000', width: 2 },
    hovertemplate: 'Demand: %{y:.0f} MW<extra></extra>',
  });

  // Charging traces (negative, below zero line)
  if (hasSim) {
    traces.push({
      x: xValues,
      y: filteredRaw.map((r) => -(simMap!.get(r.t)?.batteryChargeIn ?? 0)),
      name: 'Battery Charging',
      type: 'scatter' as const,
      mode: 'lines' as const,
      fill: 'tonexty',
      fillcolor: 'rgba(0, 188, 212, 0.5)',
      line: { width: 0.5, color: SIM_COLORS.battery },
      stackgroup: 'charge',
      hovertemplate: 'Battery Charging: %{y:.0f} MW<extra></extra>',
    });

    traces.push({
      x: xValues,
      y: filteredRaw.map((r) => -(simMap!.get(r.t)?.hydroPumpedIn ?? 0)),
      name: 'Hydro Pumping',
      type: 'scatter' as const,
      mode: 'lines' as const,
      fill: 'tonexty',
      fillcolor: 'rgba(2, 136, 209, 0.5)',
      line: { width: 0.5, color: SIM_COLORS.hydro },
      stackgroup: 'charge',
      hovertemplate: 'Hydro Pumping: %{y:.0f} MW<extra></extra>',
    });
  }

  // Hydro saved (below-zero trace showing energy preserved in reservoir)
  if (hasSim) {
    traces.push({
      x: xValues,
      y: filteredRaw.map((r) => -(simMap!.get(r.t)?.hydroSaved ?? 0)),
      name: 'Hydro Saved',
      type: 'scatter' as const,
      mode: 'lines' as const,
      fill: 'tonexty',
      fillcolor: 'rgba(46, 139, 87, 0.5)',
      line: { width: 0.5, color: '#2e8b57' },
      stackgroup: 'charge',
      hovertemplate: 'Hydro Saved: %{y:.0f} MW<extra></extra>',
    });
  }

  // SOC hover info (invisible traces on secondary axis, shown in unified hover)
  if (hasSim) {
    traces.push({
      x: xValues,
      y: filteredRaw.map((r) => {
        const sim = simMap!.get(r.t);
        return sim ? sim.hydroSOC / 1000 : null;
      }),
      name: 'Hydro SOC',
      type: 'scatter' as const,
      mode: 'lines' as const,
      line: { width: 0, color: 'transparent' },
      showlegend: false,
      yaxis: 'y2',
      connectgaps: false,
      hovertemplate: 'Hydro SOC: %{y:.1f} GWh<extra></extra>',
    });

    traces.push({
      x: xValues,
      y: filteredRaw.map((r) => {
        const sim = simMap!.get(r.t);
        return sim ? sim.batterySOC / 1000 : null;
      }),
      name: 'Battery SOC',
      type: 'scatter' as const,
      mode: 'lines' as const,
      line: { width: 0, color: 'transparent' },
      showlegend: false,
      yaxis: 'y2',
      connectgaps: false,
      hovertemplate: 'Battery SOC: %{y:.2f} GWh<extra></extra>',
    });
  }

  // Date range indication shapes — clip to displayed period
  const shapes: Partial<Plotly.Shape>[] = [];
  if (simParams?.simStartDate && simParams?.simEndDate && xValues.length > 0) {
    const viewStart = xValues[0];
    const viewEnd = xValues[xValues.length - 1];
    const rangeStart = simParams.simStartDate;
    const rangeEnd = simParams.simEndDate;
    // Only show shape if the sim range overlaps the current view
    if (rangeEnd >= viewStart! && rangeStart <= viewEnd!) {
      shapes.push({
        type: 'rect',
        xref: 'x',
        yref: 'paper',
        x0: rangeStart > viewStart! ? rangeStart : viewStart!,
        x1: rangeEnd < viewEnd! ? rangeEnd : viewEnd!,
        y0: 0,
        y1: 1,
        fillcolor: 'rgba(46, 125, 50, 0.08)',
        line: { color: 'rgba(46, 125, 50, 0.5)', width: 2, dash: 'dot' },
        layer: 'below',
      });
    }
  }

  const title = (() => {
    if (mode === 'month') return `${MONTH_NAMES[selectedMonth]} ${year}`;
    if (mode === 'week') {
      const range = getWeekDateRange(year, selectedWeek);
      return `${range.start} – ${range.end} ${year}`;
    }
    return selectedDay;
  })();

  return (
    <div className={`chart-container${fullscreen ? ' chart-fullscreen' : ''}`}>
      <div className="chart-controls">
        <div className="mode-selector">
          <button className={mode === 'day' ? 'active' : ''} onClick={() => handleModeChange('day')}>
            Day
          </button>
          <button className={mode === 'week' ? 'active' : ''} onClick={() => handleModeChange('week')}>
            Week
          </button>
          <button className={mode === 'month' ? 'active' : ''} onClick={() => handleModeChange('month')}>
            Month
          </button>
        </div>

        {mode === 'month' && (
          <div className="period-nav">
            <button className="nav-arrow" disabled={selectedMonth <= 0 && !onYearChange} onClick={() => {
              if (selectedMonth <= 0 && onYearChange) {
                onYearChange(year - 1);
                setSelectedMonth(11);
              } else {
                setSelectedMonth(selectedMonth - 1);
              }
            }}>&lsaquo;</button>
            <select value={selectedMonth} onChange={(e) => setSelectedMonth(Number(e.target.value))} className="period-selector">
              {MONTH_NAMES.map((name, idx) => (
                <option key={idx} value={idx}>
                  {name}
                </option>
              ))}
            </select>
            <button className="nav-arrow" disabled={selectedMonth >= 11 && !onYearChange} onClick={() => {
              if (selectedMonth >= 11 && onYearChange) {
                onYearChange(year + 1);
                setSelectedMonth(0);
              } else {
                setSelectedMonth(selectedMonth + 1);
              }
            }}>&rsaquo;</button>
          </div>
        )}

        {mode === 'week' && (
          <div className="period-nav">
            <button className="nav-arrow" disabled={selectedWeek <= 0 && !onYearChange} onClick={() => {
              if (selectedWeek <= 0 && onYearChange) {
                onYearChange(year - 1);
                setSelectedWeek(getWeeksInYear(year - 1) - 1);
              } else {
                setSelectedWeek(selectedWeek - 1);
              }
            }}>&lsaquo;</button>
            <select value={selectedWeek} onChange={(e) => setSelectedWeek(Number(e.target.value))} className="period-selector">
              {Array.from({ length: weeksInYear }, (_, i) => {
                const range = getWeekDateRange(year, i);
                return (
                  <option key={i} value={i}>
                    {range.start} – {range.end}
                  </option>
                );
              })}
            </select>
            <button className="nav-arrow" disabled={selectedWeek >= weeksInYear - 1 && !onYearChange} onClick={() => {
              if (selectedWeek >= weeksInYear - 1 && onYearChange) {
                onYearChange(year + 1);
                setSelectedWeek(0);
              } else {
                setSelectedWeek(selectedWeek + 1);
              }
            }}>&rsaquo;</button>
          </div>
        )}

        {mode === 'day' && (
          <div className="period-nav">
            <button className="nav-arrow" disabled={selectedDay === daysInMonth[0]} onClick={() => {
              const idx = daysInMonth.indexOf(selectedDay);
              if (idx > 0) setSelectedDay(daysInMonth[idx - 1]!);
            }}>&lsaquo;</button>
            <select value={selectedDay} onChange={(e) => setSelectedDay(e.target.value)} className="period-selector">
              {daysInMonth.map((day) => (
                <option key={day} value={day}>
                  {day}
                </option>
              ))}
            </select>
            <button className="nav-arrow" disabled={selectedDay === daysInMonth[daysInMonth.length - 1]} onClick={() => {
              const idx = daysInMonth.indexOf(selectedDay);
              if (idx < daysInMonth.length - 1) setSelectedDay(daysInMonth[idx + 1]!);
            }}>&rsaquo;</button>
          </div>
        )}

        <button
          className="fullscreen-btn"
          onClick={() => setFullscreen(!fullscreen)}
          title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'}
        >
          {fullscreen ? '\u2716' : '\u26F6'}
        </button>
      </div>

      <Plot
        key={fullscreen ? 'fs' : 'normal'}
        data={traces}
        layout={{
          title: { text: title },
          xaxis: {
            title: { text: '' },
            type: 'date',
            tickformat: mode === 'day' ? '%H:%M' : mode === 'week' ? '%d %b' : '%d %b',
            hoverformat: hoverFormat,
          },
          yaxis: { title: { text: 'Power (MW)' } },
          yaxis2: { overlaying: 'y', visible: false },
          hovermode: 'x unified',
          hoverlabel: {
            bgcolor: 'white',
            font: { size: 12 },
          },
          showlegend: !fullscreen,
          legend: {
            orientation: 'h',
            y: -0.15,
            x: 0,
            xanchor: 'left',
          },
          margin: fullscreen
            ? { t: 30, b: 10, l: 60, r: 10 }
            : { t: 50, b: 100, l: 70, r: 20 },
          height: chartHeight,
          shapes,
        }}
        config={{ responsive: true, displayModeBar: false }}
        style={{ width: '100%' }}
      />

      {hasSim && simResult && <SimStatsBar stats={simResult.stats} totalHours={simResult.hours.length} year={year} simParams={simParams} costParams={costParams} onChartViewChange={onChartViewChange} />}
    </div>
  );
}

function SimStatsBar({ stats, totalHours, year, simParams, costParams, onChartViewChange }: { stats: SimStats; totalHours: number; year: number; simParams?: SimulatorParams; costParams?: CostParams; onChartViewChange: (view: ChartView) => void }) {
  const navigateToTimestamp = useCallback((timestamp: string) => {
    if (!timestamp) return;
    const d = new Date(timestamp);
    const startOfYear = new Date(Date.UTC(year, 0, 1));
    const dayOfYear = Math.floor((d.getTime() - startOfYear.getTime()) / 86_400_000);
    const week = Math.floor(dayOfYear / 7);
    onChartViewChange({ mode: 'week', month: d.getUTCMonth(), week, day: timestamp.slice(0, 10) });
  }, [year, onChartViewChange]);

  const handlePeakClick = useCallback(() => {
    navigateToTimestamp(stats.maxUnmetTimestamp);
  }, [stats.maxUnmetTimestamp, navigateToTimestamp]);

  const handlePeakBackupClick = useCallback(() => {
    navigateToTimestamp(stats.maxBackupTimestamp);
  }, [stats.maxBackupTimestamp, navigateToTimestamp]);

  return (
    <div className="sim-stats">
      <div className="sim-stat">
        <span className="sim-stat-label">Unmet demand</span>
        <span className="sim-stat-value">{formatGWh(stats.totalUnmetMWh)}</span>
      </div>
      <div className="sim-stat">
        <span className="sim-stat-label">Hours with deficit</span>
        <span className="sim-stat-value">
          {stats.hoursWithUnmet} / {totalHours} ({((stats.hoursWithUnmet / totalHours) * 100).toFixed(1)}%)
        </span>
      </div>
      <div className="sim-stat sim-stat-clickable" onClick={handlePeakClick}>
        <span className="sim-stat-label">Peak deficit</span>
        <span className="sim-stat-value">{Math.round(stats.maxUnmetMW)} MW</span>
      </div>
      <div className="sim-stat">
        <span className="sim-stat-label">Curtailed</span>
        <span className="sim-stat-value">{formatGWh(stats.totalCurtailedMWh)}</span>
      </div>
      {stats.totalBackupMWh > 0 && (
        <div className="sim-stat">
          <span className="sim-stat-label">Backup used</span>
          <span className="sim-stat-value">{formatGWh(stats.totalBackupMWh)}</span>
        </div>
      )}
      {stats.hoursWithBackup > 0 && (
        <div className="sim-stat">
          <span className="sim-stat-label">Backup hours</span>
          <span className="sim-stat-value">{stats.hoursWithBackup.toLocaleString()} h</span>
        </div>
      )}
      {stats.maxBackupGenMW > 0 && (
        <div className="sim-stat sim-stat-clickable" onClick={handlePeakBackupClick}>
          <span className="sim-stat-label">Peak backup</span>
          <span className="sim-stat-value">{Math.round(stats.maxBackupGenMW)} MW</span>
        </div>
      )}
      {stats.totalHydroSavedMWh > 0 && (
        <div className="sim-stat">
          <span className="sim-stat-label">Hydro saved</span>
          <span className="sim-stat-value">{formatGWh(stats.totalHydroSavedMWh)}</span>
        </div>
      )}
      {stats.totalHydroPumpedMWh > 0 && (
        <div className="sim-stat">
          <span className="sim-stat-label">Hydro pumped</span>
          <span className="sim-stat-value">{formatGWh(stats.totalHydroPumpedMWh)}</span>
        </div>
      )}
      {simParams && costParams && <CostStats simParams={simParams} costParams={costParams} stats={stats} simHours={totalHours} />}
    </div>
  );
}

function formatBillions(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return (value / 1e9).toFixed(1) + 'B';
  if (abs >= 1e6) return (value / 1e6).toFixed(1) + 'M';
  if (abs >= 1e3) return (value / 1e3).toFixed(0) + 'K';
  return value.toFixed(0);
}

function lcoeTooltip(cost: CostBreakdown, stats: SimStats, _costParams: CostParams, simHours: number): string {
  const simYears = Math.max(1, simHours / 8760);
  const served = Math.max(0, stats.totalDemandMWh - stats.totalUnmetMWh);
  const totalCapex = cost.solarCapex + cost.windCapex + cost.batteryCapex + cost.batteryPowerCapex + cost.backupCapex;
  const totalOpex = cost.backupOpex + cost.solarOpex + cost.windOpex + cost.batteryOpex + cost.vollCost;
  const totalRevenue = cost.exportRevenue + cost.capacityRevenue;
  const totalGeneration = served + stats.totalCurtailedMWh;
  const curtailPct = totalGeneration > 0 ? (stats.totalCurtailedMWh / totalGeneration * 100) : 0;
  const servedPct = stats.totalDemandMWh > 0 ? (served / stats.totalDemandMWh * 100) : 0;

  const lines: string[] = [`=== LCOE Report ===`, ``];

  lines.push(`CAPEX: ${formatBillions(totalCapex)} EUR`);
  if (cost.solarCapex > 0) lines.push(`  Solar: ${formatBillions(cost.solarCapex)}`);
  if (cost.windCapex > 0) lines.push(`  Wind: ${formatBillions(cost.windCapex)}`);
  if (cost.batteryCapex > 0) lines.push(`  Battery Energy: ${formatBillions(cost.batteryCapex)}`);
  if (cost.batteryPowerCapex > 0) lines.push(`  Battery Power: ${formatBillions(cost.batteryPowerCapex)}`);
  if (cost.backupCapex > 0) lines.push(`  Gas Turbine: ${formatBillions(cost.backupCapex)}`);

  if (totalOpex > 0) {
    lines.push(``, `Lifetime OPEX: ${formatBillions(totalOpex)} EUR`);
    if (cost.solarOpex > 0) lines.push(`  Solar O&M: ${formatBillions(cost.solarOpex)}`);
    if (cost.windOpex > 0) lines.push(`  Wind O&M: ${formatBillions(cost.windOpex)}`);
    if (cost.batteryOpex > 0) lines.push(`  Battery O&M: ${formatBillions(cost.batteryOpex)}`);
    if (cost.backupOpex > 0) lines.push(`  Backup Fuel: ${formatBillions(cost.backupOpex)} (${formatGWh(stats.totalBackupMWh / simYears)}/yr)`);
    if (cost.vollCost > 0) lines.push(`  VOLL: ${formatBillions(cost.vollCost)}`);
  }

  if (totalRevenue > 0) {
    lines.push(``, `Revenue: -${formatBillions(totalRevenue)} EUR`);
    if (cost.exportRevenue > 0) lines.push(`  Export: ${formatBillions(cost.exportRevenue)}`);
    if (cost.capacityRevenue > 0) lines.push(`  Capacity: ${formatBillions(cost.capacityRevenue)}`);
  }

  lines.push(
    ``,
    `Served: ${formatGWh(served / simYears)}/yr (${servedPct.toFixed(1)}%)`,
    `LCOE: ${cost.lcoe.toFixed(1)} EUR/MWh`,
  );
  if (stats.totalCurtailedMWh > 0) {
    lines.push(`Curtailed: ${formatGWh(stats.totalCurtailedMWh / simYears)}/yr (${curtailPct.toFixed(1)}%)`);
  }
  return lines.join('\n');
}

function CostStats({ simParams, costParams, stats, simHours }: { simParams: SimulatorParams; costParams: CostParams; stats: SimStats; simHours: number }) {
  const cost = useMemo(() => computeTotalCost(
    simParams, costParams,
    stats.totalBackupMWh, stats.totalCurtailedMWh,
    stats.totalUnmetMWh, stats.totalDemandMWh,
    simHours,
  ), [simParams, costParams, stats, simHours]);

  const tooltip = useMemo(() => lcoeTooltip(cost, stats, costParams, simHours), [cost, stats, costParams, simHours]);

  return (
    <>
      <div className="sim-stat">
        <span className="sim-stat-label">CAPEX</span>
        <span className="sim-stat-value">{formatBillions(cost.solarCapex + cost.windCapex + cost.batteryCapex + cost.batteryPowerCapex + cost.backupCapex)} EUR</span>
      </div>
      <div className="sim-stat" title={tooltip} style={{ cursor: 'help' }}>
        <span className="sim-stat-label">LCOE</span>
        <span className="sim-stat-value">{cost.lcoe.toFixed(1)} EUR/MWh</span>
      </div>
    </>
  );
}
