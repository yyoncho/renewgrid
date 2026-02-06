import { useState } from 'react';
import { YearSelector } from './components/YearSelector';
import { EnergyChart } from './components/EnergyChart';
import { LoadingSpinner } from './components/LoadingSpinner';
import { useYearData } from './hooks/useYearData';

export function App() {
  const [year, setYear] = useState(2023);
  const { data, loading, error } = useYearData(year);

  return (
    <div className="app">
      <header>
        <h1>Bulgaria Energy Data</h1>
        <YearSelector year={year} onChange={setYear} />
      </header>
      <main>
        {loading && <LoadingSpinner />}
        {error && <div className="error">{error}</div>}
        {data && !loading && <EnergyChart data={data.data} year={year} />}
      </main>
    </div>
  );
}
