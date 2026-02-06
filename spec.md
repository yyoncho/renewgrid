# Renewable System Feasibility Simulator – Detailed Specification

## 1. Purpose and Scope

This application is a **policy- and system-feasibility simulator** designed to explore whether, and under what conditions, a power system similar to **Bulgaria** can replace a major generation source (primarily **nuclear**, optionally coal) with a combination of:

* Wind
* Solar
* Battery storage
* Reservoir hydro
* Limited backup (imports or gas)

The goal is **not precise dispatch or market modeling**, but to produce **directionally correct capacity estimates** (±10–15%) that:

* Refute simplistic claims (e.g. “you need X MW of solar for that day”)
* Show trade-offs between wind, solar, storage, and hydro
* Identify critical stress periods (weeks/days)
* Support scenario comparison and public-policy discussion

---

## 2. Modeling Philosophy

* **Hourly resolution** using historical data
* **Deterministic, policy-driven dispatch** (not economic optimization)
* **Perfect short-term foresight** (default 72h look-ahead)
* **Conservative bias** (older wind profiles, no spatial smoothing, no demand flexibility)
* **Feasibility-first**: backup allowed for last ~1% to avoid unrealistic overbuild

The model answers:

> *Can this system cover hourly demand most of the time, and what scale of resources is required?*

---

## 3. System Boundary and Assumptions

### Included

* National-level aggregated system
* Adequate grid capacity and interconnection
* Hybrid RES + storage projects allowed
* Instant ramping for storage and hydro

### Explicitly Excluded

* Market pricing and bidding
* Unit commitment constraints
* Internal transmission bottlenecks
* Forecast errors
* Battery degradation
* Environmental / institutional hydro constraints

These exclusions are intentional and documented.

---

## 4. Time Resolution and Horizon

* Simulation timestep: **1 hour**
* Typical run: **1 calendar year** (8,760 hours)
* Forecast horizon: **72 hours forward** (configurable)

---

## 5. Input Data

### 5.1 Historical Data Sources

Downloaded from **ASTO-ET** (or equivalent) via API and cached locally:

* Hourly demand
* Hourly wind generation
* Hourly solar generation
* Hourly or daily hydro inflows

Data volume: a few MB per year.

### 5.2 Data Handling

* Data is **preprocessed during build/deployment**
* Stored locally as compact JSON/CSV
* Versioned by year (e.g. `/data/2023.json`)
* Updated on a **scheduled redeploy** (weekly or monthly)

No runtime server-side fetching is required.

---

## 6. Generation and Storage Resources

### 6.1 Wind

* Based on historical hourly profiles
* Scaled multiplicatively by user-defined factor
* Curtailment allowed
* Conservative bias (older turbine performance)

Optional enhancement:

* Low-wind uplift factor to reflect modern turbines

---

### 6.2 Solar

* Based on historical hourly profiles
* Scaled multiplicatively
* Curtailment allowed

---

### 6.3 Batteries

User-defined parameters:

* Energy capacity (MWh)
* Power capacity (MW)
* Round-trip efficiency (optional)

Characteristics:

* Instant ramping
* No degradation modeling
* Charged from excess RES or hydro
* Primary tool for short-term balancing

---

### 6.4 Hydro (Reservoir)

Modeled as a **large seasonal battery** with constraints:

* Maximum power output (MW)
* Maximum stored energy (GWh)
* Minimum storage = 0
* Inflows from historical data

Capabilities:

* Directly serve load
* Charge batteries
* Be conserved strategically for future stress periods

---

### 6.5 Backup (Gas or Imports)

* Unlimited energy
* Limited power (configurable)
* Used only when RES + batteries + hydro are insufficient
* Target contribution: ~1% of total energy

Backup use is **reported**, not hidden.

---

## 7. Dispatch Logic (Core Algorithm)

### 7.1 Default Priority Order

1. Wind & Solar (must-take)
2. Batteries
3. Hydro
4. Backup

---

### 7.2 Look-Ahead Override Logic (Key Feature)

A 72-hour forecast is evaluated each hour.

Hydro is allowed to be used **earlier than strictly necessary** if:

* A future hour exists where:

  * Demand – RES > (battery max discharge + hydro max discharge), **or**
  * Cumulative deficit exceeds available battery energy

In that case:

* Hydro may directly serve load
* Hydro may charge batteries in advance
* Batteries and hydro may be combined across days

This prevents situations where:

* Large stored hydro energy exists
* But insufficient hydro *power* causes future peak failures

---

### 7.3 Battery vs Hydro Strategy

* Batteries handle **hourly volatility**
* Hydro handles **multi-day and seasonal gaps**
* Hydro is conserved unless forecast indicates future power or energy bottleneck

No fixed minimum reservoir level unless configured.

---

## 8. Failure Definition and Handling

A failure occurs when:

* Demand > (RES + batteries + hydro)

Actions:

* Unmet load is recorded (MW, MWh)
* Backup may cover the gap

Failures are **diagnostic**, not fatal.

---

## 9. Outputs and Reporting

### 9.1 Quantitative Metrics

* % of hours fully covered
* % of energy covered
* Total unmet MWh
* Backup energy usage
* Maximum hourly shortfall

---

### 9.2 Temporal Diagnostics

* Identification of worst days and weeks
* Hourly generation stack plots
* Storage state-of-charge over time
* Hydro reservoir level over time

---

### 9.3 Comparative Scenarios

* Different wind/solar scaling factors
* Different battery sizes
* Nuclear removed vs gas replacement

---

## 10. User Interface

* Year selection
* Scaling sliders (wind, solar)
* Storage sizing inputs
* Backup enable/disable
* Interactive charts (Energy-Charts-style)

Frontend is fully static and runs in-browser.

---

## 11. Deployment Architecture

### Preferred Setup

* **Static frontend** (GitHub Pages / Netlify / Cloudflare Pages)
* **No backend required**
* **Scheduled redeploy** to refresh data

### Data Update Flow

1. Scheduled job downloads ENTSO-E data via API key
2. Preprocess and normalize
3. Commit updated data files
4. Trigger redeployment

---

## 12. Known Limitations (Explicitly Documented)

* Perfect foresight
* No grid constraints
* No demand response
* Conservative wind performance
* Single-year weather samples

These do **not** invalidate capacity estimates, only fine-grained reliability claims.

---

## 13. Intended Use

* Policy exploration
* Scenario comparison
* Public debate support
* Educational and analytical use

**Not intended for:**

* Market dispatch
* Investment-grade planning
* Operational forecasting

---

## 14. Expected Accuracy

* Directionally correct
* Capacity estimates within ±10–15%
* Conservative bias (overestimation preferred)

---

## 15. Success Criterion

A scenario is considered viable if:

* ≥99% of hourly demand is covered without backup
* Remaining ≤1% is manageable via imports or gas

---

*This specification intentionally prioritizes clarity, transparency, and credibility over complexity.*
