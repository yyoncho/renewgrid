// import * as fs from 'node:fs';
// import * as path from 'node:path';

// const DATA_DIR = path.resolve('public/data');
// const HTML_FILE = path.resolve('coal-comparison-2025-2026.html');

// function loadYear(year: number) {
//   const file = path.join(DATA_DIR, `${year}.json`);
//   return JSON.parse(fs.readFileSync(file, 'utf-8')).data as Array<{
//     t: string;
//     fossil_lignite: number | null;
//     fossil_hard_coal: number | null;
//   }>;
// }

// function getDailyCoal(hours: ReturnType<typeof loadYear>) {
//   const daily: Record<string, number> = {};
//   for (const h of hours) {
//     const date = h.t.slice(0, 10);
//     daily[date] = (daily[date] ?? 0) + (h.fossil_lignite ?? 0) + (h.fossil_hard_coal ?? 0);
//   }
//   return daily;
// }

// // Find last date with actual 2026 data (non-zero generation in at least one hour)
// function findLastDataDate(hours: ReturnType<typeof loadYear>): string {
//   let lastDate = '';
//   for (const h of hours) {
//     const hasData = (h.fossil_lignite ?? 0) > 0 || (h.fossil_hard_coal ?? 0) > 0;
//     if (hasData) lastDate = h.t.slice(0, 10);
//   }
//   return lastDate;
// }

// const hours2025 = loadYear(2025);
// const hours2026 = loadYear(2026);

// const daily2025 = getDailyCoal(hours2025);
// const daily2026 = getDailyCoal(hours2026);

// const lastDate2026 = findLastDataDate(hours2026);
// const lastDateFormatted = lastDate2026; // e.g. "2026-03-15"
// const lastDate2025Equiv = lastDate2026.replace('2026', '2025');

// console.log(`2026 data available through: ${lastDate2026}`);

// // Build aligned date arrays (use 2025 dates as x-axis labels)
// const dates: string[] = [];
// const coal2025: number[] = [];
// const coal2026: number[] = [];

// // Extrapolate last day if incomplete (< 20 MWh avg = partial day)
// function maybeExtrapolate(daily: Record<string, number>, date: string): number {
//   const raw = daily[date] ?? 0;
//   // Full day minimum threshold ~8h * ~500MW = 4000 MWh. If less, extrapolate from prior 2 days
//   if (raw < 4000 && raw > 0) {
//     const prevDates = Object.keys(daily).filter(d => d < date).slice(-2);
//     if (prevDates.length > 0) {
//       const avg = prevDates.reduce((s, d) => s + daily[d], 0) / prevDates.length;
//       console.log(`  Extrapolating ${date}: ${Math.round(raw)} → ${Math.round(avg)} MWh (avg of prev ${prevDates.length} days)`);
//       return avg;
//     }
//   }
//   return raw;
// }

// for (const date2025 of Object.keys(daily2025).sort()) {
//   if (date2025 > lastDate2025Equiv) break;
//   const date2026 = date2025.replace('2025', '2026');
//   const val2026 = date2026 === lastDate2026
//     ? maybeExtrapolate(daily2026, date2026)
//     : (daily2026[date2026] ?? 0);

//   dates.push(date2025);
//   coal2025.push(daily2025[date2025]!);
//   coal2026.push(val2026);
// }

// // Stats
// const total2025 = coal2025.reduce((a, b) => a + b, 0);
// const total2026 = coal2026.reduce((a, b) => a + b, 0);
// const pctChange = (((total2026 - total2025) / total2025) * 100).toFixed(1);
// const avg2025 = Math.round(total2025 / coal2025.length / 24);
// const avg2026 = Math.round(total2026 / coal2026.length / 24);

// console.log(`Days compared: ${dates.length}`);
// console.log(`2025 total: ${Math.round(total2025 / 1000)} GWh, avg: ${avg2025} MW/h`);
// console.log(`2026 total: ${Math.round(total2026 / 1000)} GWh, avg: ${avg2026} MW/h`);
// console.log(`Change: ${pctChange}%`);

// // Read template and replace data section
// let html = fs.readFileSync(HTML_FILE, 'utf-8');

// const newDataBlock = `        const data = {
//             dates: ${JSON.stringify(dates)},
//             coal2025: ${JSON.stringify(coal2025.map(Math.round))},
//             coal2026: ${JSON.stringify(coal2026.map(Math.round))}
//         };`;

// html = html.replace(
//   /const data = \{[\s\S]*?\};(\s*\/\/ Convert)/,
//   `${newDataBlock}$1`
// );

// // Update note with actual last date
// html = html.replace(
//   /Данните за 2026 са налични само до [^.]+\./,
//   `Данните за 2026 са налични до ${lastDateFormatted}.`
// );

// fs.writeFileSync(HTML_FILE, html);
// console.log(`Updated ${HTML_FILE}`);
