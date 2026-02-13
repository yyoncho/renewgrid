import { useState, useEffect, useMemo } from 'react';
import type { HourlyRecord, HydroFillingRecord, YearData } from '../types';
import { useYearData } from './useYearData';

interface MultiYearData {
  data: HourlyRecord[];
  hydroFilling: HydroFillingRecord[];
  loading: boolean;
  error: string | null;
}

/** Extract year from ISO date string "YYYY-MM-DD" */
function getYear(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const year = parseInt(dateStr.slice(0, 4), 10);
  return isNaN(year) ? null : year;
}

/** Get all years needed to cover the date range [startDate, endDate] */
function getYearsInRange(startDate: string | null, endDate: string | null): number[] {
  const startYear = getYear(startDate);
  const endYear = getYear(endDate);

  if (startYear === null || endYear === null) {
    return [];
  }

  const years: number[] = [];
  for (let y = startYear; y <= endYear; y++) {
    years.push(y);
  }
  return years;
}

export function useMultiYearData(
  startDate: string | null,
  endDate: string | null,
): MultiYearData {
  const yearsNeeded = useMemo(() => getYearsInRange(startDate, endDate), [startDate, endDate]);

  // Load all required years
  const yearDataMap = new Map<number, YearData | null>();
  const yearErrors = new Map<number, string | null>();
  let allLoading = false;

  for (const year of yearsNeeded) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const { data, loading, error } = useYearData(year);
    yearDataMap.set(year, data);
    yearErrors.set(year, error);
    if (loading) allLoading = true;
  }

  // Combine data across years
  const [combined, setCombined] = useState<MultiYearData>({
    data: [],
    hydroFilling: [],
    loading: true,
    error: null,
  });

  useEffect(() => {
    // Check if any year failed to load
    let hasError: string | null = null;
    for (const [year, error] of yearErrors.entries()) {
      if (error) {
        hasError = `Failed to load year ${year}: ${error}`;
        break;
      }
    }

    if (hasError) {
      setCombined({ data: [], hydroFilling: [], loading: false, error: hasError });
      return;
    }

    // Check if all years have loaded
    if (allLoading || yearsNeeded.length === 0) {
      setCombined({ data: [], hydroFilling: [], loading: true, error: null });
      return;
    }

    for (const year of yearsNeeded) {
      if (!yearDataMap.has(year) || yearDataMap.get(year) === null) {
        setCombined({ data: [], hydroFilling: [], loading: true, error: null });
        return;
      }
    }

    // All years loaded successfully — combine them
    const allHours: HourlyRecord[] = [];
    const allHydroFilling: HydroFillingRecord[] = [];

    for (const year of yearsNeeded) {
      const yearData = yearDataMap.get(year);
      if (yearData) {
        allHours.push(...yearData.data);
        if (yearData.hydroFilling) {
          allHydroFilling.push(...yearData.hydroFilling);
        }
      }
    }

    // Filter by the requested date range
    const startTime = startDate ? new Date(startDate).getTime() : -Infinity;
    const endTime = endDate ? new Date(endDate + 'T23:59:59Z').getTime() : Infinity;

    const filteredHours = allHours.filter((hour) => {
      const hourTime = new Date(hour.t).getTime();
      return hourTime >= startTime && hourTime <= endTime;
    });

    setCombined({
      data: filteredHours,
      hydroFilling: allHydroFilling,
      loading: false,
      error: null,
    });
  }, [allLoading, yearsNeeded, yearDataMap, yearErrors, startDate, endDate]);

  return combined;
}
