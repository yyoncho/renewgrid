#!/usr/bin/env python3
"""
Analyze the effect of off-grid solar on Bulgaria's summer electricity demand.
"""

import json
import numpy as np
import pandas as pd
from pathlib import Path
from scipy import stats
import warnings
warnings.filterwarnings('ignore')

# Load all available years of data
data_dir = Path("public/data")
years_data = {}

for year_file in sorted(data_dir.glob("*.json")):
    if year_file.stem.isdigit():
        year = int(year_file.stem)
        with open(year_file) as f:
            years_data[year] = json.load(f)

print(f"Loaded data for years: {sorted(years_data.keys())}\n")

# Convert to DataFrame for analysis
all_records = []
for year, data in years_data.items():
    for record in data['data']:
        record['year'] = year
        all_records.append(record)

df = pd.DataFrame(all_records)
df['t'] = pd.to_datetime(df['t'])
df['month'] = df['t'].dt.month
df['hour'] = df['t'].dt.hour
df['date'] = df['t'].dt.date

# Filter for summer months (June, July, August)
summer_df = df[df['month'].isin([6, 7, 8])].copy()

print("=" * 80)
print("SUMMER DEMAND ANALYSIS (June, July, August)")
print("=" * 80)

# Calculate daily statistics by year
daily_stats = []
for year in sorted(years_data.keys()):
    year_data = summer_df[summer_df['year'] == year]
    if len(year_data) > 0:
        daily_stats.append({
            'year': year,
            'avg_demand': year_data['demand'].mean(),
            'min_demand': year_data['demand'].min(),
            'max_demand': year_data['demand'].max(),
            'std_demand': year_data['demand'].std(),
            'median_demand': year_data['demand'].median(),
        })

stats_df = pd.DataFrame(daily_stats)
print("\nSummer Demand Statistics by Year:")
print(stats_df.to_string(index=False))

# Calculate year-over-year changes
print("\n" + "=" * 80)
print("YEAR-OVER-YEAR DEMAND CHANGES (%):")
print("=" * 80)
for i in range(1, len(stats_df)):
    prev_year = stats_df.iloc[i-1]
    curr_year = stats_df.iloc[i]
    change = ((curr_year['avg_demand'] - prev_year['avg_demand']) / prev_year['avg_demand']) * 100
    print(f"{prev_year['year']:.0f} → {curr_year['year']:.0f}: {change:+.2f}%")

# Hourly pattern analysis - compare daytime (peak solar hours) to nighttime
print("\n" + "=" * 80)
print("HOURLY PATTERN ANALYSIS - Solar Peak Hours Effect")
print("=" * 80)

# Define periods
daytime_hours = [10, 11, 12, 13, 14, 15, 16]  # 10:00-16:59 UTC (peak solar)
night_hours = [0, 1, 2, 3, 4, 5, 22, 23]      # 0-5:59, 22-23:59 UTC

hourly_pattern = []
for year in sorted(years_data.keys()):
    year_data = summer_df[summer_df['year'] == year]
    if len(year_data) > 0:
        day_demand = year_data[year_data['hour'].isin(daytime_hours)]['demand'].mean()
        night_demand = year_data[year_data['hour'].isin(night_hours)]['demand'].mean()
        ratio = day_demand / night_demand
        delta = day_demand - night_demand

        hourly_pattern.append({
            'year': year,
            'day_avg': day_demand,
            'night_avg': night_demand,
            'delta': delta,
            'day_to_night_ratio': ratio,
        })

hourly_df = pd.DataFrame(hourly_pattern)
print("\nDaytime (10-17 UTC) vs Nighttime (0-6, 22-24 UTC) Demand:")
print(hourly_df.to_string(index=False))

# Calculate trend
print("\n" + "=" * 80)
print("DEMAND DELTA TREND (Daytime - Nighttime):")
print("=" * 80)
for i in range(len(hourly_df)):
    row = hourly_df.iloc[i]
    print(f"{row['year']:.0f}: {row['delta']:+.1f} MW (ratio: {row['day_to_night_ratio']:.3f})")

# Statistical test for trend
if len(hourly_df) >= 3:
    years_numeric = hourly_df['year'].values
    deltas = hourly_df['delta'].values
    slope, intercept, r_value, p_value, std_err = stats.linregress(years_numeric, deltas)

    print(f"\nLinear trend (delta over years):")
    print(f"  Slope: {slope:+.3f} MW/year")
    print(f"  R-squared: {r_value**2:.4f}")
    print(f"  P-value: {p_value:.4f}")
    if p_value < 0.05:
        print(f"  ✓ Statistically significant trend (p < 0.05)")
    else:
        print(f"  ✗ Not statistically significant (p ≥ 0.05)")

# Compare recent years with earlier years
print("\n" + "=" * 80)
print("STATISTICAL COMPARISON: Recent vs Earlier Period")
print("=" * 80)

recent_threshold = 2021
early_years = summer_df[summer_df['year'] < recent_threshold]['demand'].values
recent_years = summer_df[summer_df['year'] >= recent_threshold]['demand'].values

t_stat, t_pvalue = stats.ttest_ind(recent_years, early_years)
u_stat, u_pvalue = stats.mannwhitneyu(recent_years, early_years)

print(f"\nEarly period (pre-{recent_threshold}): {len(early_years)} observations")
print(f"  Mean demand: {early_years.mean():.1f} MW")
print(f"  Std dev: {early_years.std():.1f} MW")

print(f"\nRecent period ({recent_threshold}+): {len(recent_years)} observations")
print(f"  Mean demand: {recent_years.mean():.1f} MW")
print(f"  Std dev: {recent_years.std():.1f} MW")

print(f"\nDifference: {recent_years.mean() - early_years.mean():+.1f} MW "
      f"({((recent_years.mean() - early_years.mean()) / early_years.mean() * 100):+.2f}%)")

print(f"\nT-test: t={t_stat:.3f}, p={t_pvalue:.4f}")
print(f"Mann-Whitney U test: U={u_stat:.0f}, p={u_pvalue:.4f}")

if t_pvalue < 0.05:
    print(f"✓ Statistically significant difference (p < 0.05)")
else:
    print(f"✗ No statistically significant difference")

# Peak hours analysis - look for "duck curve" effect
print("\n" + "=" * 80)
print("HOURLY LOAD CURVE ANALYSIS")
print("=" * 80)

# Get hourly averages for each year
for year in [2018, 2019, 2020, 2021, 2022, 2023, 2024]:
    if year in years_data:
        year_data = summer_df[summer_df['year'] == year]
        if len(year_data) > 0:
            hourly_avg = year_data.groupby('hour')['demand'].mean()

            # Find min demand hour (typically midday with solar)
            min_hour = hourly_avg.idxmin()
            min_val = hourly_avg.min()

            # Find morning and evening peaks
            morning_peak = hourly_avg[7:12].max()
            evening_peak = hourly_avg[17:22].max()

            print(f"{year}: Low at {min_hour:02d}:00 ({min_val:.0f} MW), "
                  f"Morning peak: {morning_peak:.0f} MW, Evening peak: {evening_peak:.0f} MW")

# Solar generation during summer
print("\n" + "=" * 80)
print("SOLAR GENERATION DURING SUMMER")
print("=" * 80)

solar_stats = []
for year in sorted(years_data.keys()):
    year_data = summer_df[summer_df['year'] == year]
    if len(year_data) > 0 and 'solar' in year_data.columns:
        solar_stats.append({
            'year': year,
            'avg_solar': year_data['solar'].mean(),
            'max_solar': year_data['solar'].max(),
            'solar_during_day': year_data[year_data['hour'].isin(daytime_hours)]['solar'].mean(),
        })

if solar_stats:
    solar_df = pd.DataFrame(solar_stats)
    print("\nSolar Generation (MW):")
    print(solar_df.to_string(index=False))

    # Correlation between solar and demand reduction
    print("\n" + "=" * 80)
    print("SOLAR DEPLOYMENT IMPACT")
    print("=" * 80)

    # Check if we can detect off-grid solar impact
    # Off-grid solar reduces grid demand but won't show in generation data
    # So we look for unexplained demand reduction

    on_grid_solar = solar_df[['year', 'avg_solar']].copy()
    demand_stats = stats_df[['year', 'avg_demand']].copy()

    merge_df = on_grid_solar.merge(demand_stats, on='year')

    print("\nYear | Avg Solar | Avg Demand | Solar/Demand %")
    for _, row in merge_df.iterrows():
        pct = (row['avg_solar'] / row['avg_demand'] * 100) if row['avg_demand'] > 0 else 0
        print(f"{row['year']:.0f}  |  {row['avg_solar']:6.1f} MW | {row['avg_demand']:7.1f} MW | {pct:6.2f}%")

print("\n" + "=" * 80)
print("INTERPRETATION NOTES")
print("=" * 80)
print("""
Off-grid solar effects to look for:
1. Reduced daily peak demand during summer months
2. Smaller difference between daytime and nighttime demand
3. Flattening of the "duck curve" (reduced noon dip if grid solar) or
   increased noon dip from morning/evening peaks (if off-grid reduces absolute demand)
4. Unexplained demand reduction beyond on-grid solar accounting

Confounding factors to consider:
- More air conditioning (increases demand)
- Improved efficiency (reduces demand)
- Population growth (increases demand)
- Economic changes (affects demand)
- Temperature variations (affects demand)
- On-grid renewable penetration growth (affects demand patterns)

The ~800 MW of off-grid solar should reduce summer demand by ~1-2% if fully utilized
during peak hours, but this may be masked by other factors.
""")
