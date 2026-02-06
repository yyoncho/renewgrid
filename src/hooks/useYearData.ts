import { useState, useEffect } from 'react';
import type { YearData } from '../types';

const cache = new Map<number, YearData>();

export function useYearData(year: number) {
  const [data, setData] = useState<YearData | null>(cache.get(year) ?? null);
  const [loading, setLoading] = useState(!cache.has(year));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cache.has(year)) {
      setData(cache.get(year)!);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    const base = import.meta.env.BASE_URL;
    fetch(`${base}data/${year}.json`)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load data for ${year}`);
        return res.json() as Promise<YearData>;
      })
      .then((yearData) => {
        if (cancelled) return;
        cache.set(year, yearData);
        setData(yearData);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unknown error');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [year]);

  return { data, loading, error };
}
