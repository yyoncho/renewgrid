import { useMemo } from 'react';
import createPlotlyComponent from 'react-plotly.js/factory';
// @ts-expect-error no types for basic-dist-min
import Plotly from 'plotly.js-basic-dist-min';
import type { HydroFillingRecord } from '../types';
import type { SimHour } from '../lib/simulate';

const Plot = createPlotlyComponent(Plotly);

interface Props {
  simHours: SimHour[];
  hydroFilling?: HydroFillingRecord[];
  hydroCapacityGWh: number;
  batteryCapacityMWh: number;
  historicalMinMWh: number;
}

export function StorageLevelChart({ simHours, hydroFilling, hydroCapacityGWh, batteryCapacityMWh, historicalMinMWh }: Props) {
  const traces = useMemo(() => {
    const result: Plotly.Data[] = [];

    // Simulated hydro SOC (GWh)
    result.push({
      x: simHours.map((h) => h.t),
      y: simHours.map((h) => h.hydroSOC / 1000),
      name: 'Hydro SOC (simulated)',
      type: 'scatter' as const,
      mode: 'lines' as const,
      line: { color: '#0288d1', width: 2 },
      hovertemplate: 'Hydro SOC: %{y:.0f} GWh<extra></extra>',
    });

    // Simulated battery SOC (MWh → GWh for consistency)
    if (batteryCapacityMWh > 0) {
      result.push({
        x: simHours.map((h) => h.t),
        y: simHours.map((h) => h.batterySOC / 1000),
        name: 'Battery SOC (simulated)',
        type: 'scatter' as const,
        mode: 'lines' as const,
        line: { color: '#00bcd4', width: 2 },
        hovertemplate: 'Battery SOC: %{y:.1f} GWh<extra></extra>',
      });
    }

    // Actual hydro filling from ENTSO-E (weekly step function)
    if (hydroFilling && hydroFilling.length > 0) {
      const xFill: string[] = [];
      const yFill: number[] = [];
      for (const f of hydroFilling) {
        xFill.push(f.weekStart, f.weekEnd);
        const adjusted = Math.max(0, f.fillingMWh - historicalMinMWh) / 1000;
        yFill.push(adjusted, adjusted);
      }
      result.push({
        x: xFill,
        y: yFill,
        name: 'Hydro Filling (actual)',
        type: 'scatter' as const,
        mode: 'lines' as const,
        line: { color: '#0288d1', width: 2, dash: 'dash' },
        hovertemplate: 'Actual filling: %{y:.0f} GWh<extra></extra>',
      });
    }

    return result;
  }, [simHours, hydroFilling, hydroCapacityGWh, batteryCapacityMWh, historicalMinMWh]);

  return (
    <div className="chart-container" style={{ marginTop: 16 }}>
      <Plot
        data={traces}
        layout={{
          title: { text: 'Storage Levels' },
          xaxis: { type: 'date', title: { text: '' } },
          yaxis: { title: { text: 'Stored Energy (GWh)' }, rangemode: 'tozero' },
          hovermode: 'x unified',
          hoverlabel: { bgcolor: 'white', font: { size: 12 } },
          showlegend: true,
          legend: { orientation: 'h', y: -0.15, x: 0, xanchor: 'left' },
          margin: { t: 50, b: 80, l: 70, r: 20 },
          height: 350,
        }}
        config={{ responsive: true, displayModeBar: false }}
        style={{ width: '100%' }}
      />
    </div>
  );
}
