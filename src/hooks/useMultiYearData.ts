import { useState, useEffect, useRef } from 'react';
import type { HourlyRecord, HydroFillingRecord, YearData } from '../types';

interface MultiYearResult {
  data: HourlyRecord[];
  hydroFilling: HydroFillingRecord[];
  loading: boolean;
  error: string | null;
}

const cache = new Map<number, YearData>();

/** Extract year from ISO date string "YYYY-MM-DD" */
function getYear(dateStr: string | null): number | null {
  if (!dateStr || dateStr.length < 4) return null;
  const year = parseInt(dateStr.slice(0, 4), 10);
  if (isNaN(year) || year < 2000 || year > 2100) return null;
  return year;
}

/** Get all years needed to cover the date range [startDate, endDate] */
function getYearsInRange(startDate: string | null, endDate: string | null): number[] {
  const startYear = getYear(startDate);
  const endYear = getYear(endDate);

  if (startYear === null || endYear === null || endYear < startYear) {
    return [];
  }
  // Sanity cap: don't try to load more than 20 years
  if (endYear - startYear > 20) return [];

  const years: number[] = [];
  for (let y = startYear; y <= endYear; y++) {
    years.push(y);
  }
  return years;
}

async function loadYear(year: number): Promise<YearData> {
  if (cache.has(year)) return cache.get(year)!;
  const base = import.meta.env.BASE_URL;
  const res = await fetch(`${base}data/${year}.json`);
  if (!res.ok) throw new Error(`Failed to load data for ${year}`);
  const data = await res.json() as YearData;
  cache.set(year, data);
  return data;
}

export function useMultiYearData(
  startDate: string | null,
  endDate: string | null,
): MultiYearResult {
  const [result, setResult] = useState<MultiYearResult>({
    data: [],
    hydroFilling: [],
    loading: true,
    error: null,
  });

  // Track what's currently loaded so we don't clear it on invalid input
  const lastValidRef = useRef(result);

  useEffect(() => {
    const years = getYearsInRange(startDate, endDate);

    // Invalid/incomplete dates — keep showing last valid result
    if (years.length === 0) {
      return;
    }

    let cancelled = false;
    setResult((prev) => ({ ...prev, loading: true, error: null }));

    Promise.all(years.map(loadYear))
      .then((yearDatas) => {
        if (cancelled) return;

        const allHours: HourlyRecord[] = [];
        const allHydroFilling: HydroFillingRecord[] = [];

        for (const yearData of yearDatas) {
          allHours.push(...yearData.data);
          if (yearData.hydroFilling) {
            allHydroFilling.push(...yearData.hydroFilling);
          }
        }

        const newResult: MultiYearResult = {
          data: allHours,
          hydroFilling: allHydroFilling,
          loading: false,
          error: null,
        };
        lastValidRef.current = newResult;
        setResult(newResult);
      })
      .catch((err) => {
        if (cancelled) return;
        setResult({
          ...lastValidRef.current,
          loading: false,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      });

    return () => { cancelled = true; };
  }, [startDate, endDate]);

  return result;
}
