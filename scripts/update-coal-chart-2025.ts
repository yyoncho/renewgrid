import * as fs from 'node:fs';
import * as path from 'node:path';

const DATA_DIR = path.resolve('public/data');
const HTML_FILE = path.resolve('coal-2025-full-year.html');

function loadYear(year: number) {
  const file = path.join(DATA_DIR, `${year}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf-8')).data as Array<{
    t: string;
    fossil_lignite: number | null;
    fossil_hard_coal: number | null;
  }>;
}

function getDailyCoal(hours: ReturnType<typeof loadYear>) {
  const daily: Record<string, number> = {};
  for (const h of hours) {
    const date = h.t.slice(0, 10);
    daily[date] = (daily[date] ?? 0) + (h.fossil_lignite ?? 0) + (h.fossil_hard_coal ?? 0);
  }
  return daily;
}

const hours2025 = loadYear(2025);
const daily2025 = getDailyCoal(hours2025);

const dates = Object.keys(daily2025).sort();
const coalValues = dates.map(d => daily2025[d]!);
const hourlyAvg = coalValues.map(v => Math.round(v / 24));

const total = coalValues.reduce((a, b) => a + b, 0);
const avg = Math.round(total / coalValues.length / 24);
const max = Math.max(...hourlyAvg);
const min = Math.min(...hourlyAvg);
const maxDate = dates[hourlyAvg.indexOf(max)]!;
const minDate = dates[hourlyAvg.indexOf(min)]!;

console.log(`2025 full year coal:`);
console.log(`  Total: ${Math.round(total / 1000)} GWh`);
console.log(`  Avg hourly: ${avg} MW`);
console.log(`  Max: ${max} MW on ${maxDate}`);
console.log(`  Min: ${min} MW on ${minDate}`);

const html = `<!DOCTYPE html>
<html lang="bg">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Производство на въглища 2025 — Пълна година</title>
    <script src="https://cdn.plot.ly/plotly-latest.min.js"></script>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            margin: 0;
            padding: 20px;
            background: #f5f5f5;
        }
        .container {
            max-width: 1200px;
            margin: 0 auto;
            background: white;
            border-radius: 8px;
            padding: 20px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
        }
        h1 { color: #333; margin-top: 0; }
        .stats {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
            gap: 16px;
            margin-bottom: 20px;
        }
        .stat-box {
            background: #f9f9f9;
            padding: 14px;
            border-radius: 6px;
            border-left: 4px solid #e74c3c;
        }
        .stat-label { font-size: 11px; color: #666; text-transform: uppercase; }
        .stat-value { font-size: 20px; font-weight: bold; color: #333; }
        .stat-sub { font-size: 11px; color: #999; }
        #chart { width: 100%; height: 550px; }
    </style>
</head>
<body>
    <div class="container">
        <h1>⚡ Производство на въглища — България 2025</h1>
        <p>Средно часово производство (лигнит + твърдо въглище), дневна агрегация</p>

        <div class="stats">
            <div class="stat-box">
                <div class="stat-label">Годишен общ обем</div>
                <div class="stat-value" id="stat-total">--</div>
                <div class="stat-sub">GWh</div>
            </div>
            <div class="stat-box">
                <div class="stat-label">Средна мощност</div>
                <div class="stat-value" id="stat-avg">--</div>
                <div class="stat-sub">MW</div>
            </div>
            <div class="stat-box">
                <div class="stat-label">Максимум</div>
                <div class="stat-value" id="stat-max">--</div>
                <div class="stat-sub" id="stat-max-date">--</div>
            </div>
            <div class="stat-box">
                <div class="stat-label">Минимум</div>
                <div class="stat-value" id="stat-min">--</div>
                <div class="stat-sub" id="stat-min-date">--</div>
            </div>
        </div>

        <div id="chart"></div>
    </div>

    <script>
        // DATA_START
        const dates = ${JSON.stringify(dates)};
        const hourlyAvg = ${JSON.stringify(hourlyAvg)};
        // DATA_END

        const total = ${Math.round(total / 1000)};
        const avg = ${avg};
        const max = ${max};
        const min = ${min};
        const maxDate = '${maxDate}';
        const minDate = '${minDate}';

        document.getElementById('stat-total').textContent = total.toLocaleString();
        document.getElementById('stat-avg').textContent = avg.toLocaleString();
        document.getElementById('stat-max').textContent = max.toLocaleString();
        document.getElementById('stat-max-date').textContent = maxDate;
        document.getElementById('stat-min').textContent = min.toLocaleString();
        document.getElementById('stat-min-date').textContent = minDate;

        Plotly.newPlot('chart', [{
            x: dates,
            y: hourlyAvg,
            name: '2025',
            type: 'scatter',
            mode: 'lines',
            line: { color: '#e74c3c', width: 2 },
            fill: 'tozeroy',
            fillcolor: 'rgba(231, 76, 60, 0.1)'
        }], {
            title: { text: 'Средно часово производство на въглища — 2025 (MW)', font: { size: 16 } },
            xaxis: { title: 'Дата', showgrid: true, gridcolor: '#eee' },
            yaxis: { title: 'MW', showgrid: true, gridcolor: '#eee' },
            hovermode: 'x unified',
            plot_bgcolor: '#fafafa',
            paper_bgcolor: 'white',
            margin: { l: 70, r: 40, t: 60, b: 80 },
            font: { family: 'sans-serif', size: 12 }
        }, { responsive: true });
    </script>
</body>
</html>`;

fs.writeFileSync(HTML_FILE, html);
console.log(`Written: ${HTML_FILE}`);
