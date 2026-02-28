import { BULGARIA_EIC } from './types.js';

const BASE_URL = 'https://web-api.tp.entsoe.eu/api';
const DELAY_MS = 200;

let lastRequestTime = 0;

async function rateLimitedFetch(url: string): Promise<string> {
  const now = Date.now();
  const elapsed = now - lastRequestTime;
  if (elapsed < DELAY_MS) {
    await new Promise((r) => setTimeout(r, DELAY_MS - elapsed));
  }
  lastRequestTime = Date.now();

  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`ENTSO-E API ${res.status}: ${body.slice(0, 500)}`);
  }
  return res.text();
}

function formatDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${y}${m}${day}${h}${min}`;
}

export async function fetchLoad(
  token: string,
  periodStart: Date,
  periodEnd: Date,
): Promise<string> {
  const params = new URLSearchParams({
    securityToken: token,
    documentType: 'A65',
    processType: 'A16',
    outBiddingZone_Domain: BULGARIA_EIC,
    periodStart: formatDate(periodStart),
    periodEnd: formatDate(periodEnd),
  });
  const url = `${BASE_URL}?${params}`;
  console.log(`  Fetching load: ${periodStart.getUTCFullYear()}`);
  return rateLimitedFetch(url);
}

export async function fetchGeneration(
  token: string,
  periodStart: Date,
  periodEnd: Date,
  psrType: string,
): Promise<string> {
  const params = new URLSearchParams({
    securityToken: token,
    documentType: 'A75',
    processType: 'A16',
    in_Domain: BULGARIA_EIC,
    periodStart: formatDate(periodStart),
    periodEnd: formatDate(periodEnd),
    psrType,
  });
  const url = `${BASE_URL}?${params}`;
  console.log(`  Fetching generation ${psrType}: ${periodStart.getUTCFullYear()}`);
  return rateLimitedFetch(url);
}

export async function fetchAllGeneration(
  token: string,
  periodStart: Date,
  periodEnd: Date,
): Promise<string> {
  const params = new URLSearchParams({
    securityToken: token,
    documentType: 'A75',
    processType: 'A16',
    in_Domain: BULGARIA_EIC,
    periodStart: formatDate(periodStart),
    periodEnd: formatDate(periodEnd),
  });
  const url = `${BASE_URL}?${params}`;
  console.log(`  Fetching all generation types: ${periodStart.getUTCFullYear()}`);
  return rateLimitedFetch(url);
}

export async function fetchHydroFilling(
  token: string,
  periodStart: Date,
  periodEnd: Date,
): Promise<string> {
  const params = new URLSearchParams({
    securityToken: token,
    documentType: 'A72',
    processType: 'A16',
    in_Domain: BULGARIA_EIC,
    periodStart: formatDate(periodStart),
    periodEnd: formatDate(periodEnd),
  });
  const url = `${BASE_URL}?${params}`;
  console.log(`  Fetching hydro reservoir filling: ${periodStart.getUTCFullYear()}`);
  return rateLimitedFetch(url);
}

export async function fetchDayAheadPrices(
  token: string,
  periodStart: Date,
  periodEnd: Date,
): Promise<string> {
  const params = new URLSearchParams({
    securityToken: token,
    documentType: 'A44',
    periodStart: formatDate(periodStart),
    periodEnd: formatDate(periodEnd),
    out_Domain: BULGARIA_EIC,
  });
  const url = `${BASE_URL}?${params}`;
  console.log(`  Fetching day-ahead prices: ${periodStart.getUTCFullYear()}`);
  return rateLimitedFetch(url);
}
