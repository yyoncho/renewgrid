import type { SimulatorParams } from './simulator';
import type { HourlyRecord, HydroFillingRecord } from './index';

/** User-provided cost assumptions */
export interface CostParams {
  solarCostPerKW: number;       // EUR/kW CAPEX for added solar
  windCostPerKW: number;        // EUR/kW CAPEX for added wind
  solarOpexPerKWYear: number;   // EUR/kW/year O&M for solar
  windOpexPerKWYear: number;    // EUR/kW/year O&M for wind
  batteryCostPerKWh: number;    // EUR/kWh CAPEX for battery energy storage
  batteryOpexPerKWhYear: number; // EUR/kWh/year O&M + replacement for battery
  batteryPowerCostPerKW: number; // EUR/kW CAPEX for battery power electronics
  backupCapexPerKW: number;     // EUR/kW CAPEX for gas turbine capacity
  backupCostPerMWh: number;     // EUR/MWh OPEX for backup fuel
  amortizationYears: number;    // Years to amortize CAPEX against annual OPEX
  discountRate: number;         // Discount rate for CRF calculation (e.g., 0.07 = 7%)
  existingBatteryMWh: number;   // Already-built battery capacity (no CAPEX)
  exportPricePerMWh: number;    // EUR/MWh revenue for curtailed/exported energy
  installedSolarMW: number;     // Actual installed solar capacity (for cost calc)
  installedWindMW: number;      // Actual installed wind capacity (for cost calc)
  capacityPaymentPerKWYear: number; // EUR/kW/year revenue for gas capacity availability
}

export const DEFAULT_COST_PARAMS: CostParams = {
  solarCostPerKW: 500,
  windCostPerKW: 1000,
  solarOpexPerKWYear: 10,   // ~2% of CAPEX per year
  windOpexPerKWYear: 30,    // ~3% of CAPEX per year
  batteryCostPerKWh: 120,
  batteryOpexPerKWhYear: 2.5,
  batteryPowerCostPerKW: 150,
  backupCapexPerKW: 500,
  backupCostPerMWh: 120,
  amortizationYears: 25,
  discountRate: 0.07,
  existingBatteryMWh: 0,
  exportPricePerMWh: 0,
  installedSolarMW: 5000,
  installedWindMW: 700,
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
  windScale: [1, Infinity],
  solarScale: [1, Infinity],
  batteryPowerMW: [0, Infinity],
  batteryCapacityMWh: [0, Infinity],
  backupPowerMW: [0, Infinity],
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
  | { type: 'progress'; iteration: number; totalIterations: number; bestCost: number; bestConfig?: { windScale: number; solarScale: number; batteryPowerMW: number; batteryCapacityMWh: number } }
  | { type: 'result'; windScale: number; solarScale: number; batteryPowerMW: number; batteryCapacityMWh: number; backupPowerMW: number; totalCost: number; breakdown: CostBreakdown }
  | { type: 'error'; message: string };

export interface CostBreakdown {
  solarCapex: number;       // lifetime nominal cost (used for LCOE)
  windCapex: number;
  solarOpex: number;
  windOpex: number;
  batteryCapex: number;
  batteryPowerCapex: number;
  batteryOpex: number;
  backupCapex: number;
  backupOpex: number;
  exportRevenue: number;
  capacityRevenue: number;
  totalCost: number;
  lcoe: number;             // EUR/MWh levelized cost of energy
  // Upfront CAPEX (for display — excludes financing multiplier)
  solarCapexUpfront: number;
  windCapexUpfront: number;
  batteryCapexUpfront: number;
  batteryPowerCapexUpfront: number;
  backupCapexUpfront: number;
}
