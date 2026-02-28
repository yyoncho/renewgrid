import * as fs from 'node:fs';
import * as path from 'node:path';
import { fetchLoad, fetchAllGeneration, fetchHydroFilling, fetchDayAheadPrices } from './lib/api.js';
import { parseXml } from './lib/parser.js';
import { aggregateToHourly, parseHydroFilling } from './lib/aggregator.js';
import { PSR_TYPES, type GenerationType, type HydroFillingRecord, type ParsedTimeSeries, type YearData, type PsrCode } from './lib/types.js';

const DATA_DIR = path.resolve('public/data');
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function readToken(): string {
  // Try file first
  const tokenPath = path.resolve('token');
  if (fs.existsSync(tokenPath)) {
    const content = fs.readFileSync(tokenPath, 'utf-8').trim();
    // Handle KEY=VALUE format
    const match = content.match(/^(?:ENTSO_E_TOKEN=)?(.+)$/);
    if (match?.[1]) return match[1];
  }
  // Env var fallback
  if (process.env['ENTSOE_TOKEN']) return process.env['ENTSOE_TOKEN'];
  throw new Error('No token found. Place it in ./token or set ENTSOE_TOKEN env var.');
}

function parseArgs(): { years: number[] } {
  const args = process.argv.slice(2);
  const yearIdx = args.indexOf('--year');
  if (yearIdx !== -1 && args[yearIdx + 1]) {
    return { years: [parseInt(args[yearIdx + 1]!, 10)] };
  }
  // Default: 2015-2026
  const years: number[] = [];
  for (let y = 2015; y <= 2026; y++) years.push(y);
  return { years };
}

function shouldSkip(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  return Date.now() - stat.mtimeMs < MAX_AGE_MS;
}

async function fetchYear(token: string, year: number): Promise<void> {
  const outFile = path.join(DATA_DIR, `${year}.json`);

  if (shouldSkip(outFile)) {
    console.log(`Skipping ${year} — file is less than 7 days old`);
    return;
  }

  console.log(`\nFetching data for ${year}...`);

  const periodStart = new Date(Date.UTC(year, 0, 1));
  const periodEnd = new Date(Date.UTC(year + 1, 0, 1));

  // Fetch demand
  let demandSeries: ParsedTimeSeries[] = [];
  try {
    const demandXml = await fetchLoad(token, periodStart, periodEnd);
    demandSeries = parseXml(demandXml);
  } catch (e) {
    console.warn(`  Warning: failed to fetch demand for ${year}: ${e}`);
  }

  // Fetch all generation types in one call (more reliable than per-PSR requests)
  const generationByType = new Map<GenerationType, ParsedTimeSeries[]>();
  try {
    const allGenXml = await fetchAllGeneration(token, periodStart, periodEnd);
    const allSeries = parseXml(allGenXml);

    // Group by PSR type
    for (const series of allSeries) {
      if (!series.psrType) continue;
      const genType = PSR_TYPES[series.psrType as PsrCode];
      if (!genType) continue;

      const existing = generationByType.get(genType) ?? [];
      existing.push(series);
      generationByType.set(genType, existing);
    }
  } catch (e) {
    console.warn(`  Warning: failed to fetch generation for ${year}: ${e}`);
  }

  // Fetch hydro reservoir filling level (weekly %)
  let hydroFilling: HydroFillingRecord[] = [];
  try {
    const hydroXml = await fetchHydroFilling(token, periodStart, periodEnd);
    const hydroSeries = parseXml(hydroXml);
    hydroFilling = parseHydroFilling(hydroSeries);
    console.log(`  Hydro filling: ${hydroFilling.length} weekly records`);
  } catch (e) {
    console.warn(`  Warning: failed to fetch hydro filling for ${year}: ${e}`);
  }

  // Fetch day-ahead prices
  let priceSeries: ParsedTimeSeries[] = [];
  try {
    const priceXml = await fetchDayAheadPrices(token, periodStart, periodEnd);
    priceSeries = parseXml(priceXml);
    console.log(`  Day-ahead prices: ${priceSeries.length} series`);
  } catch (e) {
    console.warn(`  Warning: failed to fetch day-ahead prices for ${year}: ${e}`);
  }

  // Aggregate to hourly
  const data = aggregateToHourly(year, demandSeries, generationByType, priceSeries);

  const yearData: YearData = {
    meta: {
      year,
      timezone: 'UTC',
      units: 'MW',
      generatedAt: new Date().toISOString(),
    },
    data,
    hydroFilling: hydroFilling.length > 0 ? hydroFilling : undefined,
  };

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(yearData, null, 2));
  console.log(`  Wrote ${outFile} (${data.length} hours, ${(fs.statSync(outFile).size / 1024).toFixed(0)} KB)`);
}

async function main() {
  const token = readToken();
  const { years } = parseArgs();

  console.log(`ENTSO-E Data Fetcher`);
  console.log(`Years: ${years.join(', ')}`);
  console.log(`Output: ${DATA_DIR}`);

  for (const year of years) {
    await fetchYear(token, year);
  }

  console.log('\nDone!');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
