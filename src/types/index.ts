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
  nuclear: 'rgb(255,0,0)',
  fossil_lignite: 'rgb(100,80,60)',
  fossil_hard_coal: 'rgb(50,50,50)',
  fossil_coal_gas: 'rgb(80,80,80)',
  fossil_gas: 'rgb(250,150,75)',
  fossil_oil: 'rgb(125,100,75)',
  fossil_oil_shale: 'rgb(100,85,70)',
  fossil_peat: 'rgb(110,90,60)',
  biomass: 'rgb(0,150,50)',
  waste: 'rgb(84,48,5)',
  geothermal: '#e74c3c',
  hydro_reservoir: 'rgb(175,200,255)',
  hydro_ror: 'rgb(0,0,200)',
  hydro_pumped: '#cccccc',
  marine: '#1abc9c',
  solar: 'rgb(255,205,100)',
  wind_onshore: 'rgb(195,215,185)',
  wind_offshore: 'rgb(155,175,145)',
  other_renewable: '#45b39d',
  other: 'rgb(125,25,125)',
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
  other: 'Import',
};

export interface HydroStats {
  minFillingMWh: number;
  maxFillingMWh: number;
}

export type ViewLevel = 'monthly' | 'weekly' | 'daily';
