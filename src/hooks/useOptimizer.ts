import { useState, useRef, useCallback } from 'react';
import type { CostParams, OptimizationBounds, OptimizerResponse, CostBreakdown } from '../types/optimizer';
import type { SimulatorParams } from '../types/simulator';
import type { HourlyRecord, HydroFillingRecord } from '../types';

export interface OptimizerProgress {
  iteration: number;
  totalIterations: number;
  bestCost: number;
  bestConfig?: {
    windScale: number;
    solarScale: number;
    batteryPowerMW: number;
    batteryCapacityMWh: number;
  };
}

export interface OptimizerResult {
  windScale: number;
  solarScale: number;
  batteryPowerMW: number;
  batteryCapacityMWh: number;
  backupPowerMW: number;
  totalCost: number;
  breakdown: CostBreakdown;
}

export type OptimizerStatus = 'idle' | 'running' | 'done' | 'error';

export function useOptimizer() {
  const [status, setStatus] = useState<OptimizerStatus>('idle');
  const [progress, setProgress] = useState<OptimizerProgress | null>(null);
  const [result, setResult] = useState<OptimizerResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const workerRef = useRef<Worker | null>(null);

  const cancel = useCallback(() => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    setStatus('idle');
    setProgress(null);
  }, []);

  const run = useCallback((
    costParams: CostParams,
    bounds: OptimizationBounds,
    simParams: SimulatorParams,
    data: HourlyRecord[],
    hydroFilling: HydroFillingRecord[] | undefined,
    historicalMinMWh: number,
  ) => {
    cancel();

    const worker = new Worker(
      new URL('../lib/optimizer.worker.ts', import.meta.url),
      { type: 'module' },
    );
    workerRef.current = worker;

    setStatus('running');
    setProgress(null);
    setResult(null);
    setError(null);

    worker.onmessage = (e: MessageEvent<OptimizerResponse>) => {
      const msg = e.data;
      switch (msg.type) {
        case 'progress':
          setProgress({ iteration: msg.iteration, totalIterations: msg.totalIterations, bestCost: msg.bestCost, bestConfig: msg.bestConfig });
          break;
        case 'result':
          setResult({
            windScale: msg.windScale,
            solarScale: msg.solarScale,
            batteryPowerMW: msg.batteryPowerMW,
            batteryCapacityMWh: msg.batteryCapacityMWh,
            backupPowerMW: msg.backupPowerMW,
            totalCost: msg.totalCost,
            breakdown: msg.breakdown,
          });
          setStatus('done');
          worker.terminate();
          workerRef.current = null;
          break;
        case 'error':
          setError(msg.message);
          setStatus('error');
          worker.terminate();
          workerRef.current = null;
          break;
      }
    };

    worker.onerror = (e) => {
      setError(e.message || 'Worker error');
      setStatus('error');
      workerRef.current = null;
    };

    worker.postMessage({
      type: 'start',
      costParams,
      bounds,
      simParams,
      data,
      hydroFilling,
      historicalMinMWh,
    });
  }, [cancel]);

  return { status, progress, result, error, run, cancel };
}
