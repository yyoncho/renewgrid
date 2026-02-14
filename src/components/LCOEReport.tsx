import { useMemo } from 'react';
import type { SimulatorParams } from '../types/simulator';
import type { CostParams } from '../types/optimizer';
import type { SimStats } from '../lib/simulate';
import { computeTotalCost } from '../lib/optimizer';

interface Props {
  simParams: SimulatorParams;
  costParams: CostParams;
  stats: SimStats;
  simHours: number;
  onClose: () => void;
}

function formatNum(n: number, decimals = 1): string {
  return n.toFixed(decimals);
}

function formatBig(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return n.toFixed(0);
}

export function LCOEReport({ simParams, costParams, stats, simHours, onClose }: Props) {
  const cost = useMemo(() => computeTotalCost(
    simParams, costParams,
    stats.totalBackupMWh, stats.totalCurtailedMWh,
    stats.totalUnmetMWh, stats.totalDemandMWh,
    simHours,
  ), [simParams, costParams, stats, simHours]);

  const simYears = Math.max(1, simHours / 8760);
  const served = Math.max(0, stats.totalDemandMWh - stats.totalUnmetMWh);
  const lifetimeServed = (served / simYears) * costParams.amortizationYears;

  // Capital Recovery Factor: CRF = i(1+i)^n / ((1+i)^n - 1)
  const i = costParams.discountRate;
  const n = costParams.amortizationYears;
  const crf = (i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1);

  // Estimated capacity factors for Bulgaria (can be made configurable later)
  const solarCF = 0.16;  // ~16% for Bulgaria
  const windCF = 0.25;   // ~25% for Bulgaria

  // Standalone LCOE using Lazard formula (EUR/MWh)
  // LCOE = (CAPEX × CRF + Fixed O&M) / (8760 × CF)
  const solarStandaloneLCOE = (costParams.solarCostPerKW * crf + costParams.solarOpexPerKWYear) / (8.76 * solarCF);
  const windStandaloneLCOE = (costParams.windCostPerKW * crf + costParams.windOpexPerKWYear) / (8.76 * windCF);

  // Per-component LCOE contributions to system LCOE (EUR/MWh)
  const solarSystemLCOE = lifetimeServed > 0 ? (cost.solarCapex + cost.solarOpex) / lifetimeServed : 0;
  const windSystemLCOE = lifetimeServed > 0 ? (cost.windCapex + cost.windOpex) / lifetimeServed : 0;
  const batteryLCOE = lifetimeServed > 0 ? (cost.batteryCapex + cost.batteryPowerCapex + cost.batteryOpex) / lifetimeServed : 0;
  const backupLCOE = lifetimeServed > 0 ? (cost.backupCapex + cost.backupOpex) / lifetimeServed : 0;
  const exportCredit = lifetimeServed > 0 ? cost.exportRevenue / lifetimeServed : 0;

  return (
    <div className="lcoe-report-overlay" onClick={onClose}>
      <div className="lcoe-report" onClick={(e) => e.stopPropagation()}>
        <div className="lcoe-report-header">
          <h2>LCOE Report</h2>
          <button className="lcoe-report-close" onClick={onClose}>&times;</button>
        </div>

        <div className="lcoe-report-content">
          <section className="lcoe-section">
            <h3>Standalone LCOE (Lazard Formula)</h3>
            <p className="lcoe-note">
              Theoretical cost per technology using standard formula: LCOE = (CAPEX × CRF + O&M) / (8760 × CF)
            </p>
            <table className="lcoe-table">
              <thead>
                <tr>
                  <th>Technology</th>
                  <th>CAPEX × CRF</th>
                  <th>O&M</th>
                  <th>Capacity Factor</th>
                  <th>LCOE (EUR/MWh)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Solar</td>
                  <td>{formatNum(costParams.solarCostPerKW * crf)}</td>
                  <td>{formatNum(costParams.solarOpexPerKWYear)}</td>
                  <td>{formatNum(solarCF * 100, 0)}%</td>
                  <td className="lcoe-value">{formatNum(solarStandaloneLCOE)}</td>
                </tr>
                <tr>
                  <td>Wind</td>
                  <td>{formatNum(costParams.windCostPerKW * crf)}</td>
                  <td>{formatNum(costParams.windOpexPerKWYear)}</td>
                  <td>{formatNum(windCF * 100, 0)}%</td>
                  <td className="lcoe-value">{formatNum(windStandaloneLCOE)}</td>
                </tr>
              </tbody>
            </table>
            <p className="lcoe-note">
              CRF = {formatNum(crf, 4)} (discount rate {formatNum(costParams.discountRate * 100, 0)}%, {costParams.amortizationYears} years).
              Capacity factors estimated for Bulgaria.
            </p>
          </section>

          <section className="lcoe-section">
            <h3>System LCOE (After Curtailment, Backup, Export)</h3>
            <p className="lcoe-note">
              Actual system cost accounting for all components, curtailment losses, backup fuel, and revenues.
            </p>
            <table className="lcoe-table lcoe-breakdown-table">
              <thead>
                <tr>
                  <th>Component</th>
                  <th>Contribution (EUR/MWh)</th>
                </tr>
              </thead>
              <tbody>
                {cost.solarCapex + cost.solarOpex > 0 && (
                  <tr>
                    <td>Solar</td>
                    <td className="lcoe-value">{formatNum(solarSystemLCOE)}</td>
                  </tr>
                )}
                {cost.windCapex + cost.windOpex > 0 && (
                  <tr>
                    <td>Wind</td>
                    <td className="lcoe-value">{formatNum(windSystemLCOE)}</td>
                  </tr>
                )}
                {cost.batteryCapex + cost.batteryPowerCapex + cost.batteryOpex > 0 && (
                  <tr>
                    <td>Battery</td>
                    <td className="lcoe-value">{formatNum(batteryLCOE)}</td>
                  </tr>
                )}
                {cost.backupCapex + cost.backupOpex > 0 && (
                  <tr>
                    <td>Backup (CAPEX + fuel)</td>
                    <td className="lcoe-value">{formatNum(backupLCOE)}</td>
                  </tr>
                )}
                {cost.vollCost > 0 && (
                  <tr>
                    <td>VOLL penalty</td>
                    <td className="lcoe-value">{formatNum(cost.vollCost / lifetimeServed)}</td>
                  </tr>
                )}
                {cost.exportRevenue > 0 && (
                  <tr className="lcoe-credit">
                    <td>Export revenue</td>
                    <td className="lcoe-value">-{formatNum(exportCredit)}</td>
                  </tr>
                )}
                {cost.capacityRevenue > 0 && (
                  <tr className="lcoe-credit">
                    <td>Capacity payments</td>
                    <td className="lcoe-value">-{formatNum(cost.capacityRevenue / lifetimeServed)}</td>
                  </tr>
                )}
                <tr className="lcoe-total">
                  <td><strong>System LCOE</strong></td>
                  <td className="lcoe-value"><strong>{formatNum(cost.lcoe)} EUR/MWh</strong></td>
                </tr>
              </tbody>
            </table>
            <p className="lcoe-note">
              System LCOE = Total Lifetime Cost / Lifetime Served Energy ({formatBig(lifetimeServed)} MWh).
            </p>
          </section>

          <section className="lcoe-section">
            <h3>Methodology</h3>
            <p>
              LCOE (Levelized Cost of Energy) represents the average cost per MWh of electricity produced over a project's lifetime,
              accounting for capital costs, operations & maintenance, fuel, and financing.
            </p>
            <div className="lcoe-formula">
              <strong>Standard Formula (per technology):</strong><br />
              LCOE = (CAPEX × CRF + Fixed O&M) / (8760 × Capacity Factor) + Variable O&M + Fuel Cost
            </div>
            <p className="lcoe-note">
              Where <strong>CRF</strong> (Capital Recovery Factor) = i(1+i)<sup>n</sup> / ((1+i)<sup>n</sup> - 1)
              with i = discount rate, n = economic life.
            </p>
            <p className="lcoe-sources">
              Sources: <a href="https://www.lazard.com/research-insights/levelized-cost-of-energyplus-lcoeplus/" target="_blank" rel="noopener">Lazard LCOE+</a>,
              {' '}<a href="https://www.nlr.gov/analysis/tech-lcoe-documentation" target="_blank" rel="noopener">NREL LCOE Calculator</a>
            </p>
          </section>

          <section className="lcoe-section">
            <h3>System Configuration</h3>
            <table className="lcoe-table">
              <tbody>
                <tr>
                  <td>Solar capacity</td>
                  <td>{formatNum(simParams.solarScale * costParams.installedSolarMW / 1000)} GW ({simParams.solarScale}× baseline)</td>
                </tr>
                <tr>
                  <td>Wind capacity</td>
                  <td>{formatNum(simParams.windScale * costParams.installedWindMW / 1000)} GW ({simParams.windScale}× baseline)</td>
                </tr>
                <tr>
                  <td>Battery</td>
                  <td>{formatNum(simParams.batteryPowerMW / 1000)} GW / {formatNum(simParams.batteryCapacityMWh / 1000)} GWh</td>
                </tr>
                <tr>
                  <td>Backup power</td>
                  <td>{formatNum(simParams.backupPowerMW / 1000)} GW</td>
                </tr>
                <tr>
                  <td>Simulation period</td>
                  <td>{simYears.toFixed(1)} years ({simHours.toLocaleString()} hours)</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="lcoe-section">
            <h3>Cost Assumptions</h3>
            <table className="lcoe-table">
              <thead>
                <tr>
                  <th>Component</th>
                  <th>CAPEX</th>
                  <th>O&M</th>
                  <th>Amortization</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Solar</td>
                  <td>{costParams.solarCostPerKW} EUR/kW</td>
                  <td>{costParams.solarOpexPerKWYear} EUR/kW/yr</td>
                  <td rowSpan={5}>{costParams.amortizationYears} years</td>
                </tr>
                <tr>
                  <td>Wind</td>
                  <td>{costParams.windCostPerKW} EUR/kW</td>
                  <td>{costParams.windOpexPerKWYear} EUR/kW/yr</td>
                </tr>
                <tr>
                  <td>Battery (energy)</td>
                  <td>{costParams.batteryCostPerKWh} EUR/kWh</td>
                  <td>{costParams.batteryOpexPerKWhYear} EUR/kWh/yr</td>
                </tr>
                <tr>
                  <td>Battery (power)</td>
                  <td>{costParams.batteryPowerCostPerKW} EUR/kW</td>
                  <td>—</td>
                </tr>
                <tr>
                  <td>Backup gen</td>
                  <td>{costParams.backupCapexPerKW} EUR/kW</td>
                  <td>{costParams.backupCostPerMWh} EUR/MWh fuel</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="lcoe-section">
            <h3>Energy Balance</h3>
            <table className="lcoe-table">
              <tbody>
                <tr>
                  <td>Demand</td>
                  <td>{formatNum(stats.totalDemandMWh / simYears / 1000)} GWh/yr</td>
                  <td className="lcoe-pct">100%</td>
                </tr>
                <tr>
                  <td>Served</td>
                  <td>{formatNum(served / simYears / 1000)} GWh/yr</td>
                  <td className="lcoe-pct">{formatNum(stats.totalDemandMWh > 0 ? served / stats.totalDemandMWh * 100 : 0)}%</td>
                </tr>
                <tr>
                  <td>Unmet</td>
                  <td>{formatNum(stats.totalUnmetMWh / simYears / 1000)} GWh/yr</td>
                  <td className="lcoe-pct">{formatNum(stats.totalDemandMWh > 0 ? stats.totalUnmetMWh / stats.totalDemandMWh * 100 : 0)}%</td>
                </tr>
                <tr>
                  <td>Curtailed</td>
                  <td>{formatNum(stats.totalCurtailedMWh / simYears / 1000)} GWh/yr</td>
                  <td className="lcoe-pct">{formatNum((served + stats.totalCurtailedMWh) > 0 ? stats.totalCurtailedMWh / (served + stats.totalCurtailedMWh) * 100 : 0)}%</td>
                </tr>
                <tr>
                  <td>Backup fuel used</td>
                  <td>{formatNum(stats.totalBackupMWh / simYears / 1000)} GWh/yr</td>
                  <td className="lcoe-pct">{stats.hoursWithBackup} hours/yr</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="lcoe-section">
            <h3>Cost Breakdown</h3>
            <table className="lcoe-table">
              <thead>
                <tr>
                  <th>Component</th>
                  <th>CAPEX</th>
                  <th>Lifetime O&M</th>
                  <th>Total</th>
                  <th>LCOE</th>
                </tr>
              </thead>
              <tbody>
                {cost.solarCapex + cost.solarOpex > 0 && (
                  <tr>
                    <td>Solar</td>
                    <td>{formatBig(cost.solarCapex)}</td>
                    <td>{formatBig(cost.solarOpex)}</td>
                    <td>{formatBig(cost.solarCapex + cost.solarOpex)}</td>
                    <td className="lcoe-value">{formatNum(solarSystemLCOE)}</td>
                  </tr>
                )}
                {cost.windCapex + cost.windOpex > 0 && (
                  <tr>
                    <td>Wind</td>
                    <td>{formatBig(cost.windCapex)}</td>
                    <td>{formatBig(cost.windOpex)}</td>
                    <td>{formatBig(cost.windCapex + cost.windOpex)}</td>
                    <td className="lcoe-value">{formatNum(windSystemLCOE)}</td>
                  </tr>
                )}
                {cost.batteryCapex + cost.batteryPowerCapex + cost.batteryOpex > 0 && (
                  <tr>
                    <td>Battery</td>
                    <td>{formatBig(cost.batteryCapex + cost.batteryPowerCapex)}</td>
                    <td>{formatBig(cost.batteryOpex)}</td>
                    <td>{formatBig(cost.batteryCapex + cost.batteryPowerCapex + cost.batteryOpex)}</td>
                    <td className="lcoe-value">{formatNum(batteryLCOE)}</td>
                  </tr>
                )}
                {cost.backupCapex + cost.backupOpex > 0 && (
                  <tr>
                    <td>Backup</td>
                    <td>{formatBig(cost.backupCapex)}</td>
                    <td>{formatBig(cost.backupOpex)}</td>
                    <td>{formatBig(cost.backupCapex + cost.backupOpex)}</td>
                    <td className="lcoe-value">{formatNum(backupLCOE)}</td>
                  </tr>
                )}
                {cost.vollCost > 0 && (
                  <tr>
                    <td>VOLL</td>
                    <td>—</td>
                    <td>{formatBig(cost.vollCost)}</td>
                    <td>{formatBig(cost.vollCost)}</td>
                    <td className="lcoe-value">{formatNum(cost.vollCost / lifetimeServed)}</td>
                  </tr>
                )}
                {(cost.exportRevenue > 0 || cost.capacityRevenue > 0) && (
                  <tr className="lcoe-credit">
                    <td>Revenue</td>
                    <td>—</td>
                    <td>-{formatBig(cost.exportRevenue + cost.capacityRevenue)}</td>
                    <td>-{formatBig(cost.exportRevenue + cost.capacityRevenue)}</td>
                    <td className="lcoe-value">-{formatNum((cost.exportRevenue + cost.capacityRevenue) / lifetimeServed)}</td>
                  </tr>
                )}
                <tr className="lcoe-total">
                  <td><strong>Total</strong></td>
                  <td><strong>{formatBig(cost.solarCapex + cost.windCapex + cost.batteryCapex + cost.batteryPowerCapex + cost.backupCapex)}</strong></td>
                  <td><strong>{formatBig(cost.solarOpex + cost.windOpex + cost.batteryOpex + cost.backupOpex + cost.vollCost - cost.exportRevenue - cost.capacityRevenue)}</strong></td>
                  <td><strong>{formatBig(cost.totalCost)}</strong></td>
                  <td className="lcoe-value"><strong>{formatNum(cost.lcoe)}</strong></td>
                </tr>
              </tbody>
            </table>
            <p className="lcoe-note">
              All costs over {costParams.amortizationYears} years. LCOE = Total Cost / Lifetime Served Energy ({formatBig(lifetimeServed)} MWh).
            </p>
          </section>

          <section className="lcoe-section">
            <h3>Detailed OPEX ({costParams.amortizationYears} years)</h3>
            <table className="lcoe-table">
              <tbody>
                {cost.solarOpex > 0 && (
                  <tr>
                    <td>Solar O&M</td>
                    <td>{formatBig(cost.solarOpex)} EUR ({formatBig(cost.solarOpex / costParams.amortizationYears)}/yr)</td>
                  </tr>
                )}
                {cost.windOpex > 0 && (
                  <tr>
                    <td>Wind O&M</td>
                    <td>{formatBig(cost.windOpex)} EUR ({formatBig(cost.windOpex / costParams.amortizationYears)}/yr)</td>
                  </tr>
                )}
                {cost.batteryOpex > 0 && (
                  <tr>
                    <td>Battery O&M</td>
                    <td>{formatBig(cost.batteryOpex)} EUR ({formatBig(cost.batteryOpex / costParams.amortizationYears)}/yr)</td>
                  </tr>
                )}
                {cost.backupOpex > 0 && (
                  <tr>
                    <td>Backup fuel</td>
                    <td>{formatBig(cost.backupOpex)} EUR ({formatBig(cost.backupOpex / costParams.amortizationYears)}/yr, {formatNum(stats.totalBackupMWh / simYears / 1000)} GWh/yr @ {costParams.backupCostPerMWh} EUR/MWh)</td>
                  </tr>
                )}
                {cost.vollCost > 0 && (
                  <tr>
                    <td>VOLL penalty</td>
                    <td>{formatBig(cost.vollCost)} EUR</td>
                  </tr>
                )}
                <tr className="lcoe-total">
                  <td><strong>Total OPEX</strong></td>
                  <td><strong>{formatBig(cost.solarOpex + cost.windOpex + cost.batteryOpex + cost.backupOpex + cost.vollCost)} EUR</strong></td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>
      </div>
    </div>
  );
}
