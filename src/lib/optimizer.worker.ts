import { optimize } from './optimizer';
import type { OptimizerRequest, OptimizerResponse } from '../types/optimizer';

self.onmessage = (e: MessageEvent<OptimizerRequest>) => {
  const msg = e.data;
  if (msg.type !== 'start') return;

  try {
    const result = optimize({
      costParams: msg.costParams,
      bounds: msg.bounds,
      baseSimParams: msg.simParams,
      data: msg.data,
      hydroFilling: msg.hydroFilling,
      historicalMinMWh: msg.historicalMinMWh,
      onProgress: (iteration, totalIterations, bestCost, bestValues) => {
        const response: OptimizerResponse = {
          type: 'progress', iteration, totalIterations, bestCost,
          bestConfig: bestValues ? {
            windScale: Math.round(bestValues.windScale * 10) / 10,
            solarScale: Math.round(bestValues.solarScale * 10) / 10,
            batteryPowerMW: Math.round(bestValues.batteryPowerMW),
            batteryCapacityMWh: Math.round(bestValues.batteryCapacityMWh),
          } : undefined,
        };
        self.postMessage(response);
      },
    });

    const response: OptimizerResponse = {
      type: 'result',
      windScale: result.windScale,
      solarScale: result.solarScale,
      batteryPowerMW: result.batteryPowerMW,
      batteryCapacityMWh: result.batteryCapacityMWh,
      backupPowerMW: result.backupPowerMW,
      totalCost: result.totalCost,
      breakdown: result.breakdown,
    };
    self.postMessage(response);
  } catch (err) {
    const response: OptimizerResponse = {
      type: 'error',
      message: err instanceof Error ? err.message : 'Unknown error',
    };
    self.postMessage(response);
  }
};
