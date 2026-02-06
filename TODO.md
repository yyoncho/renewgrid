# TODO

## Data Quality
- [ ] Investigate why ENTSO-E API has ~6.5% missing nuclear values while manually downloaded CSVs don't
  - Current workaround: linear interpolation for nuclear gaps
  - Possible causes:
    - Different API endpoints (aggregated vs per-PSR)
    - CSV export uses different backend data source
    - Manual downloads might use a more reliable endpoint
  - Action: Compare API endpoint used for CSV export vs our REST API calls

## Features
- [ ] Add ability to download data as CSV for verification
- [ ] Add data quality indicators/warnings in UI
