import { useMemo, useState, useCallback } from 'react';
import createPlotlyComponent from 'react-plotly.js/factory';
// @ts-expect-error no types for basic-dist-min
import Plotly from 'plotly.js-basic-dist-min';
import type { HourlyRecord } from '../types';
import { GENERATION_KEYS, GENERATION_COLORS, GENERATION_LABELS } from '../types';

const Plot = createPlotlyComponent(Plotly);

interface Props {
  data: HourlyRecord[];
  year: number;
}

type ViewMode = 'day' | 'week' | 'month';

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

function filterDataForPeriod(
  data: HourlyRecord[],
  mode: ViewMode,
  selectedMonth: number,
  selectedWeek: number,
  selectedDay: string,
): HourlyRecord[] {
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
  // day
  return data.filter((r) => r.t.startsWith(selectedDay));
}

export function EnergyChart({ data, year }: Props) {
  const [mode, setMode] = useState<ViewMode>('month');
  const [selectedMonth, setSelectedMonth] = useState(0);
  const [selectedWeek, setSelectedWeek] = useState(0);
  const [selectedDay, setSelectedDay] = useState(() => {
    const firstDate = data[0]?.t.slice(0, 10) ?? `${year}-01-01`;
    return firstDate;
  });

  const weeksInYear = useMemo(() => getWeeksInYear(year), [year]);

  const daysInMonth = useMemo(() => {
    const daysInMonthCount = new Date(Date.UTC(year, selectedMonth + 1, 0)).getUTCDate();
    return Array.from({ length: daysInMonthCount }, (_, i) => {
      const day = i + 1;
      return `${year}-${String(selectedMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    });
  }, [year, selectedMonth]);

  const filteredData = useMemo(() => {
    return filterDataForPeriod(data, mode, selectedMonth, selectedWeek, selectedDay);
  }, [data, mode, selectedMonth, selectedWeek, selectedDay]);

  const handleModeChange = useCallback((newMode: ViewMode) => {
    setMode(newMode);
  }, []);

  const hoverFormat = mode === 'day' ? '%H:%M' : '%d %b %Y, %H:%M';

  const traces: Plotly.Data[] = GENERATION_KEYS.map((key) => ({
    x: filteredData.map((r) => r.t),
    y: filteredData.map((r) => r[key] ?? 0),
    name: GENERATION_LABELS[key],
    type: 'scatter' as const,
    mode: 'lines' as const,
    fill: 'tonexty',
    fillcolor: GENERATION_COLORS[key],
    line: { width: 0.5, color: GENERATION_COLORS[key] },
    stackgroup: 'one',
    hovertemplate: `${GENERATION_LABELS[key]}: %{y} MW<extra></extra>`,
  }));

  traces.push({
    x: filteredData.map((r) => r.t),
    y: filteredData.map((r) => r.demand ?? 0),
    name: 'Demand',
    type: 'scatter' as const,
    mode: 'lines' as const,
    line: { color: '#000000', width: 2 },
    hovertemplate: 'Demand: %{y} MW<extra></extra>',
  });

  const title =
    mode === 'month'
      ? `${MONTH_NAMES[selectedMonth]} ${year}`
      : mode === 'week'
        ? `Week ${selectedWeek + 1}, ${year}`
        : `${selectedDay}`;

  return (
    <div className="chart-container">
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
          <select value={selectedMonth} onChange={(e) => setSelectedMonth(Number(e.target.value))} className="period-selector">
            {MONTH_NAMES.map((name, idx) => (
              <option key={idx} value={idx}>
                {name}
              </option>
            ))}
          </select>
        )}

        {mode === 'week' && (
          <select value={selectedWeek} onChange={(e) => setSelectedWeek(Number(e.target.value))} className="period-selector">
            {Array.from({ length: weeksInYear }, (_, i) => (
              <option key={i} value={i}>
                Week {i + 1}
              </option>
            ))}
          </select>
        )}

        {mode === 'day' && (
          <select value={selectedDay} onChange={(e) => setSelectedDay(e.target.value)} className="period-selector">
            {daysInMonth.map((day) => (
              <option key={day} value={day}>
                {day}
              </option>
            ))}
          </select>
        )}
      </div>

      <Plot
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
          hovermode: 'x unified',
          hoverlabel: {
            bgcolor: 'white',
            font: { size: 12 },
          },
          showlegend: true,
          legend: {
            orientation: 'h',
            y: -0.15,
            x: 0,
            xanchor: 'left',
          },
          margin: { t: 50, b: 100, l: 70, r: 20 },
          height: 550,
        }}
        config={{ responsive: true, displayModeBar: false }}
        style={{ width: '100%' }}
      />
    </div>
  );
}
