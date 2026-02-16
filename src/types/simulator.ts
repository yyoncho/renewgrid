export interface SimulatorParams {
  // What to replace (removed from supply)
  replaceCoal: boolean;
  replaceGas: boolean;
  replaceNuclear: boolean;
  replaceImport: boolean;

  // Scale factors (multipliers, 1 = current)
  windScale: number;
  solarScale: number;

  // Battery storage
  batteryPowerMW: number;
  batteryCapacityMWh: number;
  batteryInitialSocPct: number | null; // null = auto (100% full)

  // Backup generator (unlimited energy, power-limited)
  backupPowerMW: number;

  // Hydro reservoir
  hydroPowerMW: number;
  hydroCapacityGWh: number;
  hydroInitialSocPct: number | null; // null = auto from ENTSO-E filling data

  // Pumped hydro (charge from excess)
  hydroPumpPowerMW: number;
  hydroPumpEfficiency: number; // 0-1

  // Export capacity limit
  exportCapacityMW: number; // Max export MW (0 = unlimited)

  // Simulation date range
  simStartDate: string | null; // ISO "YYYY-MM-DD" or null for year start
  simEndDate: string | null;   // ISO "YYYY-MM-DD" or null for year end
}

export const DEFAULT_PARAMS: SimulatorParams = {
  replaceCoal: true,
  replaceGas: true,
  replaceNuclear: false,
  replaceImport: true,

  windScale: 1,
  solarScale: 1,

  batteryPowerMW: 5000,
  batteryCapacityMWh: 15000,
  batteryInitialSocPct: null,

  backupPowerMW: 0,

  hydroPowerMW: 1600,
  hydroCapacityGWh: 1253,
  hydroInitialSocPct: null,

  hydroPumpPowerMW: 0,
  hydroPumpEfficiency: 0.80,

  exportCapacityMW: 3300,

  simStartDate: null,
  simEndDate: null,
};
