// DEV ONLY: the fixture behind harness/r724-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. R-724: MonoAreaChart with running totals that go below zero.
// Every value is invented.
import ReactDOM from "react-dom/client";
import { MonoAreaChart } from "./components/ui";
import "./index.css";

const day = (i: number) => `Jun ${i + 1}`;
const money = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(Math.round(v)).toLocaleString("en-US")}`;
const axis = (v: number) => `$${v >= 1000 ? `${Math.round(v / 1000)}k` : Math.round(v)}`;
// A month that buys early and sells late: far below zero, then most of the way back.
const deep = Array.from({ length: 30 }, (_, i) => (i < 3 ? 0 : i < 8 ? -150000 : i < 23 ? -178000 : i < 27 ? -20000 : i < 29 ? 9000 : -7200));
const before = Array.from({ length: 30 }, (_, i) => (i < 4 ? 0 : i < 8 ? 2000 : i < 12 ? 8000 : i < 16 ? 9200 : i === 16 ? 14500 : 1100));
const sets: { id: string; name: string; values: number[]; prev?: number[] }[] = [
  { id: "deep", name: "Far below zero, then back", values: deep, prev: before },
  { id: "half", name: "Only below zero, month half over", values: deep.slice(0, 14).map((v) => v / 20) },
  { id: "plus", name: "Never below zero", values: before.map((v, i) => v + i * 300), prev: before },
];

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="p-8 space-y-6" style={{ maxWidth: 900 }}>
    {sets.map((s) => (
      <div key={s.id} id={s.id}>
        <div className="text-[13px] text-muted mb-3">{s.name}</div>
        <MonoAreaChart values={s.values} prev={s.prev} total={30} label={day} format={money} formatAxis={axis} seriesName="Profit" />
        <div className="after border border-line rounded-card p-3 text-[13px]">The card under the chart</div>
      </div>
    ))}
  </div>,
);
