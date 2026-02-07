import type { SimulatorParams } from './simulator';
import type { HourlyRecord, HydroFillingRecord } from './index';

/** User-provided cost assumptions */
export interface CostParams {
  solarCostPerKW: number;       // EUR/kW CAPEX for added solar
  windCostPerKW: number;        // EUR/kW CAPEX for added wind
  batteryCostPerKW: number;     // EUR/kW CAPEX for battery inverter
  batteryCostPerKWh: number;    // EUR/kWh CAPEX for battery storage
  backupCapexPerKW: number;     // EUR/kW CAPEX for gas turbine capacity
  backupCostPerMWh: number;     // EUR/MWh OPEX for backup fuel
  amortizationYears: number;    // Years to amortize CAPEX against annual OPEX
  existingBatteryMWh: number;   // Already-built battery capacity (no CAPEX)
  exportPricePerMWh: number;    // EUR/MWh revenue for curtailed/exported energy
  installedSolarMW: number;     // Actual installed solar capacity (for cost calc)
  installedWindMW: number;      // Actual installed wind capacity (for cost calc)
  vollPerMWh: number;           // EUR/MWh penalty for unmet demand (Value of Lost Load)
  capacityPaymentPerKWYear: number; // EUR/kW/year revenue for gas capacity availability
}

export const DEFAULT_COST_PARAMS: CostParams = {
  solarCostPerKW: 400,
  windCostPerKW: 1000,
  batteryCostPerKW: 200,
  batteryCostPerKWh: 120,
  backupCapexPerKW: 500,
  backupCostPerMWh: 120,
  amortizationYears: 25,
  existingBatteryMWh: 15000,
  exportPricePerMWh: 0,
  installedSolarMW: 5000,
  installedWindMW: 700,
  vollPerMWh: 10000,
  capacityPaymentPerKWYear: 0,
};

/** Search bounds for each optimized variable */
export interface OptimizationBounds {
  windScale: [number, number];
  solarScale: [number, number];
  batteryPowerMW: [number, number];
  batteryCapacityMWh: [number, number];
  backupPowerMW: [number, number];
}

export const DEFAULT_BOUNDS: OptimizationBounds = {
  windScale: [1, 30],
  solarScale: [1, 30],
  batteryPowerMW: [0, 50000],
  batteryCapacityMWh: [0, 200000],
  backupPowerMW: [0, 10000],
};

/** Messages from main thread to worker */
export interface OptimizerRequest {
  type: 'start';
  costParams: CostParams;
  bounds: OptimizationBounds;
  simParams: SimulatorParams;
  data: HourlyRecord[];
  hydroFilling?: HydroFillingRecord[];
  historicalMinMWh: number;
}

/** Messages from worker to main thread */
export type OptimizerResponse =
  | { type: 'progress'; iteration: number; totalIterations: number; bestCost: number }
  | { type: 'result'; windScale: number; solarScale: number; batteryPowerMW: number; batteryCapacityMWh: number; backupPowerMW: number; totalCost: number; breakdown: CostBreakdown }
  | { type: 'error'; message: string };

export interface CostBreakdown {
  solarCapex: number;
  windCapex: number;
  batteryPowerCapex: number;
  batteryStorageCapex: number;
  backupCapex: number;
  backupOpex: number;
  exportRevenue: number;
  vollCost: number;
  capacityRevenue: number;
  totalCost: number;
}
