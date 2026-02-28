import type { ParsedTimeSeries, HourlyRecord, GenerationType, HydroFillingRecord } from './types.js';
import { GENERATION_TYPES } from './types.js';

export function aggregateToHourly(
  year: number,
  demandSeries: ParsedTimeSeries[],
  generationByType: Map<GenerationType, ParsedTimeSeries[]>,
  priceSeries: ParsedTimeSeries[] = [],
): HourlyRecord[] {
  const startOfYear = new Date(Date.UTC(year, 0, 1));
  const startOfNextYear = new Date(Date.UTC(year + 1, 0, 1));
  const totalHours = Math.round(
    (startOfNextYear.getTime() - startOfYear.getTime()) / 3_600_000,
  );

  const demand = buildHourlyMap(demandSeries, startOfYear);
  const genMaps = new Map<GenerationType, Map<number, number>>();
  for (const genType of GENERATION_TYPES) {
    genMaps.set(
      genType,
      buildHourlyMap(generationByType.get(genType) ?? [], startOfYear),
    );
  }
  const prices = buildHourlyMap(priceSeries, startOfYear);

  const records: HourlyRecord[] = [];
  for (let h = 0; h < totalHours; h++) {
    const t = new Date(startOfYear.getTime() + h * 3_600_000);
    const record: Record<string, string | number | null> = {
      t: t.toISOString().replace('.000Z', 'Z'),
      demand: roundOrNull(demand.get(h)),
    };
    for (const genType of GENERATION_TYPES) {
      record[genType] = roundOrNull(genMaps.get(genType)!.get(h));
    }
    if (prices.size > 0) {
      record.priceEUR = roundOrNull(prices.get(h));
    }
    records.push(record as unknown as HourlyRecord);
  }

  // Interpolate missing nuclear values (nuclear runs continuously, so gaps are data errors)
  interpolateNuclear(records);

  return records;
}

function buildHourlyMap(
  seriesList: ParsedTimeSeries[],
  startOfYear: Date,
): Map<number, number> {
  const buckets = new Map<number, number[]>();

  for (const series of seriesList) {
    for (const pt of series.points) {
      const hourIdx = Math.floor(
        (pt.start.getTime() - startOfYear.getTime()) / 3_600_000,
      );
      if (hourIdx < 0) continue;
      const arr = buckets.get(hourIdx);
      if (arr) {
        arr.push(pt.value);
      } else {
        buckets.set(hourIdx, [pt.value]);
      }
    }
  }

  const result = new Map<number, number>();
  for (const [idx, values] of buckets) {
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    result.set(idx, avg);
  }

  return result;
}

export function parseHydroFilling(series: ParsedTimeSeries[]): HydroFillingRecord[] {
  const records: HydroFillingRecord[] = [];
  for (const s of series) {
    for (const pt of s.points) {
      records.push({
        weekStart: pt.start.toISOString().replace('.000Z', 'Z'),
        weekEnd: pt.end.toISOString().replace('.000Z', 'Z'),
        fillingMWh: pt.value,
      });
    }
  }
  records.sort((a, b) => new Date(a.weekStart).getTime() - new Date(b.weekStart).getTime());
  return records;
}

function roundOrNull(v: number | undefined): number | null {
  return v !== undefined ? Math.round(v) : null;
}

function interpolateNuclear(records: HourlyRecord[]): void {
  for (let i = 0; i < records.length; i++) {
    if (records[i]!.nuclear !== null) continue;

    // Find previous non-null
    let prev: number | null = null;
    for (let j = i - 1; j >= 0 && j >= i - 24; j--) {
      if (records[j]!.nuclear !== null) {
        prev = records[j]!.nuclear;
        break;
      }
    }

    // Find next non-null
    let next: number | null = null;
    for (let j = i + 1; j < records.length && j <= i + 24; j++) {
      if (records[j]!.nuclear !== null) {
        next = records[j]!.nuclear;
        break;
      }
    }

    // Interpolate or use available value
    if (prev !== null && next !== null) {
      records[i]!.nuclear = Math.round((prev + next) / 2);
    } else if (prev !== null) {
      records[i]!.nuclear = prev;
    } else if (next !== null) {
      records[i]!.nuclear = next;
    }
  }
}
