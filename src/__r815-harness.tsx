// DEV ONLY (R-815). Invented lists, to try the searchable dropdown by hand and in the browser pane.
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { installSearchSelect } from "./lib/searchSelect";
import "./index.css";

installSearchSelect();

const FRUIT = ["Apple", "Apricot", "Banana", "Blackberry", "Cherry", "Fig", "Grape", "Lemon", "Mango", "Melon", "Orange", "Peach", "Pear", "Plum"];
const inp = "h-9 px-3 rounded-lg border border-line bg-surface text-[13px] text-ink-2";

function Harness() {
  const [long, setLong] = useState("");
  const [grouped, setGrouped] = useState("b2");
  const [short, setShort] = useState("no");
  const [inModal, setInModal] = useState("Fig");
  const [modal, setModal] = useState(false);
  const [changes, setChanges] = useState(0);
  return (
    <div className="p-6 space-y-5 max-w-md text-ink">
      <div className="text-[13px] text-muted" id="state">{JSON.stringify({ long, grouped, short, inModal, changes, modal })}</div>
      <label className="block text-[13px]">Long list
        <select id="long" className={`${inp} block mt-1 w-full`} value={long} onChange={(e) => { setLong(e.target.value); setChanges((n) => n + 1); }}>
          <option value="">Pick a fruit</option>
          {FRUIT.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
      </label>
      <label className="block text-[13px]">Long list with headings
        <select id="grouped" className={`${inp} block mt-1 w-full`} value={grouped} onChange={(e) => setGrouped(e.target.value)}>
          <optgroup label="North yard">{[1, 2, 3, 4, 5].map((n) => <option key={n} value={`a${n}`}>Dock {n}</option>)}</optgroup>
          <optgroup label="South yard">{[1, 2, 3, 4, 5].map((n) => <option key={n} value={`b${n}`} disabled={n === 4}>Bay {n}</option>)}</optgroup>
        </select>
      </label>
      <label className="block text-[13px]">Short list (stays the system one)
        <select id="short" className={`${inp} block mt-1`} value={short} onChange={(e) => setShort(e.target.value)}>
          <option value="yes">Yes</option><option value="no">No</option><option value="maybe">Maybe</option>
        </select>
      </label>
      <button id="open-modal" className="ui-btn" onClick={() => setModal(true)}>Open a window</button>
      {modal && (
        <div className="fixed inset-0 z-[90] bg-black/40 flex items-end justify-center" tabIndex={-1}
             onKeyDown={(e) => { if (e.key === "Escape") setModal(false); }}>
          <div className="bg-surface border border-line rounded-xl p-5 mb-6 w-[320px]">
            <div className="text-[13px] mb-2">A window near the bottom of the screen</div>
            <select id="in-modal" className={`${inp} w-full`} value={inModal} onChange={(e) => setInModal(e.target.value)}>
              {FRUIT.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </div>
        </div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><Harness /></React.StrictMode>);
