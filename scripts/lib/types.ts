export const PSR_TYPES = {
  B01: 'biomass',
  B02: 'fossil_lignite',
  B03: 'fossil_coal_gas',
  B04: 'fossil_gas',
  B05: 'fossil_hard_coal',
  B06: 'fossil_oil',
  B07: 'fossil_oil_shale',
  B08: 'fossil_peat',
  B09: 'geothermal',
  B10: 'hydro_pumped',
  B11: 'hydro_ror',
  B12: 'hydro_reservoir',
  B13: 'marine',
  B14: 'nuclear',
  B15: 'other_renewable',
  B16: 'solar',
  B17: 'waste',
  B18: 'wind_offshore',
  B19: 'wind_onshore',
  B20: 'other',
} as const;

export type PsrCode = keyof typeof PSR_TYPES;
export type GenerationType = (typeof PSR_TYPES)[PsrCode];

export const GENERATION_TYPES = Object.values(PSR_TYPES);

export interface HourlyRecord {
  t: string;
  demand: number | null;
  biomass: number | null;
  fossil_lignite: number | null;
  fossil_coal_gas: number | null;
  fossil_gas: number | null;
  fossil_hard_coal: number | null;
  fossil_oil: number | null;
  fossil_oil_shale: number | null;
  fossil_peat: number | null;
  geothermal: number | null;
  hydro_pumped: number | null;
  hydro_ror: number | null;
  hydro_reservoir: number | null;
  marine: number | null;
  nuclear: number | null;
  other_renewable: number | null;
  solar: number | null;
  waste: number | null;
  wind_offshore: number | null;
  wind_onshore: number | null;
  other: number | null;
  priceEUR?: number | null;
}

export interface HydroFillingRecord {
  weekStart: string;
  weekEnd: string;
  fillingMWh: number;
}

export interface YearData {
  meta: {
    year: number;
    timezone: string;
    units: string;
    generatedAt: string;
  };
  data: HourlyRecord[];
  hydroFilling?: HydroFillingRecord[];
}

export const BULGARIA_EIC = '10YCA-BULGARIA-R';

export interface ParsedTimeSeriesPoint {
  start: Date;
  end: Date;
  value: number;
}

export interface ParsedTimeSeries {
  psrType?: string;
  resolution: string;
  points: ParsedTimeSeriesPoint[];
}
