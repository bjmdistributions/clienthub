import { useEffect, useMemo, useRef, useState } from "react";
import type { GeoJSONSource, Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import { Maximize2, Phone } from "lucide-react";
import StatusPill from "./StatusPill";
import { cssRgb, hex, loadMapLibre, loadStyle, openLogisticsSettings, readColors, safeFit, themeKey } from "./LogisticsMap";
import { recolor } from "../lib/freightMapStyle";
import { STAGES, STATUS_LABEL, emailedLine, outreach, saidLine, spread, stageOf, type Lead, type MapAnswer, type Stage } from "../lib/outreach";

// 2D outreach activity map (MapLibre on OpenFreeMap):
// Bland gray = emailed with no response yet (recedes cleanly underneath);
// Vivid colors = replies, has goods, suppliers, converted deals, and bounced/blocked errors on top.

const PINS = "cc-pins", DOTS = "cc-dots";

const STAGE_Z: Record<Stage, number> = {
  not_emailed: 0,
  emailed: 1,
  waiting: 2,
  stop: 3,
  bounced: 4,
  replied: 5,
  has_goods: 6,
  supplier: 7,
  converted: 8,
};

export default function ColdCallsMap({
  leads,
  onOpen,
  compact = false,
  listLabel = "",
  onExpand,
}: {
  leads: Lead[];
  onOpen: (id: string) => void;
  compact?: boolean;
  listLabel?: string;
  onExpand?: () => void;
}) {
  const [ans, setAns] = useState<MapAnswer | null>(null);
  const [error, setError] = useState("");
  const [lib, setLib] = useState<typeof import("maplibre-gl") | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [theme, setTheme] = useState(themeKey);
  const [picked, setPicked] = useState<string | null>(null);
  const [stageFilter, setStageFilter] = useState<Stage | "all">("all");
  const [styled, setStyled] = useState(0);
  const el = useRef<HTMLDivElement>(null);
  const ready = useRef(false);
  const lastFitKey = useRef("");

  useEffect(() => {
    let dead = false, timer = 0;
    const ask = async () => {
      try {
        const a = await outreach.map();
        if (dead) return;
        setAns(a); setError("");
        if (a.pending > 0 && !a.problem) timer = window.setTimeout(ask, 15_000);
      } catch (e) { if (!dead) setError(e instanceof Error ? e.message : String(e)); }
    };
    ask();
    return () => { dead = true; window.clearTimeout(timer); };
  }, [leads.length]);

  useEffect(() => {
    let dead = false;
    loadMapLibre().then((l) => { if (!dead) setLib(l); }).catch(() => { if (!dead) setError("The map could not load. Check your connection."); });
    return () => { dead = true; };
  }, []);

  useEffect(() => {
    const mo = new MutationObserver(() => setTheme(themeKey()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);

  const byId = useMemo(() => new Map(leads.map((l) => [l.id, l])), [leads]);
  const pins = useMemo(() => spread((ans?.pins ?? []).filter((p) => byId.has(p.id))), [ans, byId]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const p of pins) { const s = stageOf(byId.get(p.id)!); c[s] = (c[s] ?? 0) + 1; }
    return c;
  }, [pins, byId]);

  const visiblePins = useMemo(() => {
    const base = stageFilter === "all" ? pins : pins.filter((p) => stageOf(byId.get(p.id)!) === stageFilter);
    return [...base].sort((a, b) => STAGE_Z[stageOf(byId.get(a.id)!)] - STAGE_Z[stageOf(byId.get(b.id)!)]);
  }, [pins, stageFilter, byId]);

  useEffect(() => {
    if (!lib || !el.current) return;
    const m = new lib.Map({
      container: el.current, style: { version: 8, sources: {}, layers: [] }, center: [-98.35, 39.5], zoom: compact ? 2.8 : 3.2, minZoom: 2, maxZoom: 17,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, renderWorldCopies: false,
    });
    m.touchZoomRotate.disableRotation();
    m.addControl(new lib.NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new lib.AttributionControl({ compact: true }), "bottom-right");
    m.on("style.load", () => {
      const paper = hex(cssRgb("--c-map-paper"));
      m.addSource(PINS, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({
        id: DOTS, type: "circle", source: PINS,
        paint: {
          "circle-radius": [
            "interpolate", ["linear"], ["zoom"],
            3, ["case", ["==", ["get", "active"], 1], 6, 4.2],
            10, ["case", ["==", ["get", "active"], 1], 9.5, 6.5],
          ],
          "circle-color": ["get", "c"],
          "circle-opacity": ["case", ["==", ["get", "active"], 1], 0.95, 0.48],
          "circle-stroke-color": paper,
          "circle-stroke-width": ["case", ["==", ["get", "sel"], 1], 3.5, ["==", ["get", "active"], 1], 1.8, 1],
        },
      });
      ready.current = true;
      setStyled((n) => n + 1);
    });
    const hit = (e: MapMouseEvent): [[number, number], [number, number]] => [[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]];
    m.on("click", (e) => {
      if (!ready.current) return;
      const f = m.queryRenderedFeatures(hit(e), { layers: [DOTS] })[0];
      setPicked(f ? String(f.properties?.id) : null);
    });
    m.on("mousemove", (e) => { if (ready.current) m.getCanvas().style.cursor = m.queryRenderedFeatures(hit(e), { layers: [DOTS] }).length ? "pointer" : ""; });
    setMap(m);
    return () => { ready.current = false; setMap(null); m.remove(); };
  }, [lib, compact]);

  useEffect(() => {
    if (!map) return;
    let dead = false;
    const c = readColors();
    loadStyle(c.dark).then((style) => {
      if (dead) return;
      ready.current = false;
      map.setStyle(recolor(style, c) as unknown as Parameters<MapLibreMap["setStyle"]>[0], { diff: false });
    }).catch(() => { if (!dead) setError("The map could not load. Check your connection."); });
    return () => { dead = true; };
  }, [map, theme]);

  useEffect(() => {
    if (!map || !ready.current) return;
    const colour = Object.fromEntries(STAGES.map(([s, , token]) => [s, hex(cssRgb(token))]));
    const src = map.getSource(PINS) as GeoJSONSource | undefined;
    void src?.setData({
      type: "FeatureCollection",
      features: visiblePins.map((p) => {
        const st = stageOf(byId.get(p.id)!);
        const active = st !== "emailed" && st !== "not_emailed" ? 1 : 0;
        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [p.lng, p.lat] },
          properties: { id: p.id, c: colour[st], sel: p.id === picked ? 1 : 0, active },
        };
      }),
    });
    const fitKey = `${listLabel}|${pins.length}`;
    if (pins.length && lastFitKey.current !== fitKey) {
      let w = 180, s = 90, e = -180, n = -90;
      for (const p of pins) { w = Math.min(w, p.lng); e = Math.max(e, p.lng); s = Math.min(s, p.lat); n = Math.max(n, p.lat); }
      if (safeFit(map, [[w, s], [e, n]], compact ? 34 : 48, 11)) lastFitKey.current = fitKey;
    }
  }, [map, visiblePins, pins, picked, byId, styled, listLabel, compact]);

  const sel = picked ? byId.get(picked) : undefined;
  const selPin = pins.find((p) => p.id === picked);
  const waiting = ans?.pending ?? 0;
  const notOnMap = leads.length - pins.length;
  const activeLegend = STAGES.filter(([s]) => (counts[s] ?? 0) > 0 || s === "emailed" || s === "replied" || s === "converted");

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <button
            type="button"
            onClick={() => setStageFilter("all")}
            className={`ui-opt !py-0.5 !px-2 !text-[11.5px] ${stageFilter === "all" ? "on" : ""}`}
          >
            All pins <span className="tabular-nums opacity-60 ml-1">{pins.length}</span>
          </button>
          {activeLegend.map(([s, lb, token]) => {
            const n = counts[s] ?? 0;
            const isGray = s === "emailed" || s === "not_emailed";
            return (
              <button
                key={s}
                type="button"
                onClick={() => setStageFilter(stageFilter === s ? "all" : s)}
                className={`ui-opt !py-0.5 !px-2 !text-[11.5px] inline-flex items-center gap-1.5 ${stageFilter === s ? "on" : ""}`}
              >
                <span
                  className="inline-block w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: `rgb(var(${token}))`, opacity: isGray ? 0.55 : 1 }}
                />
                <span>{lb}</span>
                <span className="tabular-nums opacity-60">{n}</span>
              </button>
            );
          })}
        </div>
        {compact && onExpand && (
          <button type="button" onClick={onExpand} className="ui-btn !py-1 !px-2 !text-[11.5px] inline-flex items-center gap-1 shrink-0">
            <Maximize2 size={12} /> Full map
          </button>
        )}
      </div>
      {ans?.problem ? (
        <div className="mb-2 text-[12px] text-warning-ink flex flex-wrap items-center gap-2">
          {ans.problem === "no_key" ? "Pins need the route key the Logistics map uses." : "OpenRouteService refused the route key."}
          <button onClick={openLogisticsSettings} className="underline">Open Settings</button>
        </div>
      ) : (waiting > 0 || (!compact && notOnMap > 0)) && (
        <p className="mb-2 text-[12px] text-muted">
          {waiting > 0 ? `Placing the rest on the map, ${waiting} to go. ` : ""}
          {!compact && notOnMap > 0 && waiting === 0 ? `${notOnMap} not on the map: no street address in their notes and no city and state.` : ""}
        </p>
      )}
      {error && <p className="mb-2 text-[12px] text-danger-ink">{error}</p>}
      <div className={`relative ${compact ? "h-[360px]" : "h-[560px]"} rounded-xl overflow-hidden border border-line bg-surface-2`}>
        {/* Its own height, not inset-0: MapLibre's stylesheet makes the container position: relative. */}
        <div ref={el} className="h-full w-full" />
        {sel && (
          <div className="absolute left-3 bottom-3 w-[340px] max-w-[calc(100%-24px)] bg-surface rounded-xl shadow-lg p-3.5 border border-line">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[14px] font-medium text-ink truncate">{sel.company}</div>
                <div className="text-[12.5px] text-muted truncate">
                  {[sel.city, sel.state].filter(Boolean).join(", ")}{selPin?.place === "city" ? ", placed by city" : ""}
                </div>
              </div>
              <StatusPill tone={sel.delivery_status ? "danger" : "neutral"} size="md">
                {sel.delivery_status ? (sel.delivery_status === "blocked" ? "Blocked" : "Bounced") : (STATUS_LABEL[sel.status] ?? sel.status)}
              </StatusPill>
            </div>
            {(sel.phone_shown || sel.phone) && (
              <div className="mt-2 text-[15px] font-medium text-ink tabular-nums inline-flex items-center gap-1.5 select-text">
                <Phone size={14} className="text-muted" />{sel.phone_shown || sel.phone}
              </div>
            )}
            {sel.delivery_error ? (
              <div className="mt-1.5 text-[12.5px] text-danger-ink">{sel.delivery_error}</div>
            ) : (
              <div className="mt-1 text-[12.5px] text-ink-2">
                {emailedLine(sel)}{sel.texted ? `, texted by ${sel.texted.by || "the team"}` : ""}
              </div>
            )}
            {sel.said && <div className="mt-1.5 text-[13px] text-ink line-clamp-3">{saidLine(sel.said)}</div>}
            <div className="mt-3 flex gap-2">
              <button onClick={() => onOpen(sel.id)} className="ui-btn ui-btn-ink">Open</button>
              <button onClick={() => setPicked(null)} className="ui-btn">Close</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
