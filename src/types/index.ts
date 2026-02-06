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

export type GenerationKey =
  | 'biomass'
  | 'fossil_lignite'
  | 'fossil_coal_gas'
  | 'fossil_gas'
  | 'fossil_hard_coal'
  | 'fossil_oil'
  | 'fossil_oil_shale'
  | 'fossil_peat'
  | 'geothermal'
  | 'hydro_pumped'
  | 'hydro_ror'
  | 'hydro_reservoir'
  | 'marine'
  | 'nuclear'
  | 'other_renewable'
  | 'solar'
  | 'waste'
  | 'wind_offshore'
  | 'wind_onshore'
  | 'other';

export const GENERATION_KEYS: GenerationKey[] = [
  'nuclear',
  'fossil_lignite',
  'fossil_hard_coal',
  'fossil_coal_gas',
  'fossil_gas',
  'fossil_oil',
  'fossil_oil_shale',
  'fossil_peat',
  'biomass',
  'waste',
  'geothermal',
  'hydro_reservoir',
  'hydro_ror',
  'hydro_pumped',
  'marine',
  'solar',
  'wind_onshore',
  'wind_offshore',
  'other_renewable',
  'other',
];

export const GENERATION_COLORS: Record<GenerationKey, string> = {
  nuclear: '#9b59b6',
  fossil_lignite: '#8b4513',
  fossil_hard_coal: '#555555',
  fossil_coal_gas: '#777777',
  fossil_gas: '#e67e22',
  fossil_oil: '#2c3e50',
  fossil_oil_shale: '#6c5b7b',
  fossil_peat: '#a0522d',
  biomass: '#27ae60',
  waste: '#95a5a6',
  geothermal: '#e74c3c',
  hydro_reservoir: '#2e8b57',
  hydro_ror: '#66cdaa',
  hydro_pumped: '#8fbc8f',
  marine: '#1abc9c',
  solar: '#f4c430',
  wind_onshore: '#4a90d9',
  wind_offshore: '#1a5276',
  other_renewable: '#45b39d',
  other: '#bdc3c7',
};

export const GENERATION_LABELS: Record<GenerationKey, string> = {
  nuclear: 'Nuclear',
  fossil_lignite: 'Lignite',
  fossil_hard_coal: 'Hard Coal',
  fossil_coal_gas: 'Coal-derived Gas',
  fossil_gas: 'Natural Gas',
  fossil_oil: 'Oil',
  fossil_oil_shale: 'Oil Shale',
  fossil_peat: 'Peat',
  biomass: 'Biomass',
  waste: 'Waste',
  geothermal: 'Geothermal',
  hydro_reservoir: 'Hydro Reservoir',
  hydro_ror: 'Hydro Run-of-River',
  hydro_pumped: 'Hydro Pumped',
  marine: 'Marine',
  solar: 'Solar',
  wind_onshore: 'Wind Onshore',
  wind_offshore: 'Wind Offshore',
  other_renewable: 'Other Renewable',
  other: 'Other',
};

export interface HydroStats {
  minFillingMWh: number;
  maxFillingMWh: number;
}

export type ViewLevel = 'monthly' | 'weekly' | 'daily';
