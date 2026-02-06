interface Props {
  year: number;
  onChange: (year: number) => void;
}

const YEARS: number[] = [];
for (let y = 2015; y <= 2026; y++) YEARS.push(y);

export function YearSelector({ year, onChange }: Props) {
  return (
    <select
      value={year}
      onChange={(e) => onChange(Number(e.target.value))}
      className="year-selector"
    >
      {YEARS.map((y) => (
        <option key={y} value={y}>
          {y}
        </option>
      ))}
    </select>
  );
}
