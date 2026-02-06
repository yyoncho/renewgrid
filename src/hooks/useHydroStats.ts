import { useState, useEffect } from 'react';
import type { HydroStats } from '../types';

let cached: HydroStats | null = null;

export function useHydroStats() {
  const [stats, setStats] = useState<HydroStats | null>(cached);

  useEffect(() => {
    if (cached) return;
    const base = import.meta.env.BASE_URL;
    fetch(`${base}data/hydro-stats.json`)
      .then((r) => r.json() as Promise<HydroStats>)
      .then((data) => {
        cached = data;
        setStats(data);
      })
      .catch(() => {});
  }, []);

  return stats;
}
