import { XMLParser } from 'fast-xml-parser';
import type { ParsedTimeSeries, ParsedTimeSeriesPoint } from './types.js';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  isArray: (name) => name === 'TimeSeries' || name === 'Point' || name === 'Period',
});

function parseISODuration(iso: string): number {
  const match = iso.match(/PT(\d+)M/);
  if (match?.[1]) return parseInt(match[1], 10);
  const hourMatch = iso.match(/PT(\d+)H/);
  if (hourMatch?.[1]) return parseInt(hourMatch[1], 10) * 60;
  return 60;
}

function parsePeriod(
  period: Record<string, unknown>,
  psrType: string | undefined,
): ParsedTimeSeries | null {
  const timeInterval = period.timeInterval as Record<string, string> | undefined;
  if (!timeInterval?.start) return null;

  const start = new Date(timeInterval.start);
  const resolutionStr = period.resolution as string;
  const resolutionMinutes = parseISODuration(resolutionStr);

  const points: unknown[] = Array.isArray(period.Point)
    ? period.Point
    : period.Point
      ? [period.Point]
      : [];

  const parsed: ParsedTimeSeriesPoint[] = [];
  for (const p of points) {
    const pt = p as Record<string, unknown>;
    const position = parseInt(pt.position as string, 10);
    const quantity = parseFloat(pt.quantity as string);

    const pointStart = new Date(
      start.getTime() + (position - 1) * resolutionMinutes * 60_000,
    );
    const pointEnd = new Date(
      pointStart.getTime() + resolutionMinutes * 60_000,
    );

    parsed.push({ start: pointStart, end: pointEnd, value: quantity });
  }

  return {
    psrType,
    resolution: resolutionStr,
    points: parsed,
  };
}

export function parseXml(xml: string): ParsedTimeSeries[] {
  const doc = xmlParser.parse(xml);

  const root =
    doc.GL_MarketDocument ??
    doc.Publication_MarketDocument ??
    doc;

  const timeSeriesList: unknown[] = root.TimeSeries
    ? Array.isArray(root.TimeSeries)
      ? root.TimeSeries
      : [root.TimeSeries]
    : [];

  const result: ParsedTimeSeries[] = [];

  for (const ts of timeSeriesList) {
    const tsObj = ts as Record<string, unknown>;
    const psrTypeObj = tsObj.MktPSRType as Record<string, unknown> | undefined;
    const psrType = psrTypeObj?.psrType as string | undefined;

    // Period can be a single object or an array
    const periods: unknown[] = Array.isArray(tsObj.Period)
      ? tsObj.Period
      : tsObj.Period
        ? [tsObj.Period]
        : [];

    for (const period of periods) {
      const parsed = parsePeriod(period as Record<string, unknown>, psrType);
      if (parsed) result.push(parsed);
    }
  }

  return result;
}
