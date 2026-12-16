// R-822/R-824: Eclipse gets to know the company. A full-window slide show, one question a slide, that the
// workspace owner answers once for everyone; a Logistics-only account gets its own four questions about loads;
// nobody else, an accountant included, ever sees it. The server decides which of those an account is
// (GET /api/agent/profile) and refuses a save from anyone else, so this file only draws what it is told.
//
// It lives in its own file and talks to the Eclipse panel through window events, because the panel is being
// reworked elsewhere: `eclipse-opened` (the panel was opened) and `eclipse-setup` (open the slides now).
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Building2, Truck, X } from "lucide-react";
import { agentApi, type EclipseProfile } from "../../lib/agentApi";
import { deck, pitchDraft, starting, summary, type Answers, type SetupKind, type Slide } from "../../lib/eclipseSetup";
import { Button } from "../ui";
import { toast } from "../Toast";
import { CompanionAvatar, type CompanionMood } from "./CompanionAvatar";
import "./eclipseSetup.css";

// What the server said about this account, shared by the host below and the menu line inside the panel.
let current: EclipseProfile | null = null;
const subs = new Set<() => void>();
function setCurrent(p: EclipseProfile | null) {
  current = p;
  subs.forEach((f) => f());
}
function useProfile(): EclipseProfile | null {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => current,
  );
}

/** The one line in Eclipse's More menu. Nothing at all for an account that has no setup. */
export function EclipseSetupMenuItem({ onPick }: { onPick: () => void }) {
  const p = useProfile();
  if (!p || !p.can_edit || p.kind === "none") return null;
  const company = p.kind === "company";
  return (
    <button
      type="button"
      onClick={() => {
        onPick();
        window.dispatchEvent(new CustomEvent("eclipse-setup"));
      }}
      className="w-full flex items-center gap-2 px-3 py-2 text-left text-muted hover:text-ink hover:bg-surface-2"
    >
      {company ? <Building2 size={13} /> : <Truck size={13} />}
      <span>{company ? "About your company" : "About your loads"}</span>
    </button>
  );
}

/** Mounted once beside the Eclipse panel. Opens the slides the first time, or when the menu line asks. */
export function EclipseSetupHost({ accountKey }: { accountKey: string }) {
  const p = useProfile();
  const [open, setOpen] = useState(false);
  const offered = useRef(false);

  useEffect(() => {
    let live = true;
    offered.current = false;
    setCurrent(null);
    agentApi
      .profile()
      .then((r) => live && setCurrent(r.profile))
      // A server that does not know the route yet, or no connection: no setup is offered.
      .catch(() => live && setCurrent(null));
    return () => {
      live = false;
    };
  }, [accountKey]);

  useEffect(() => {
    const ask = () => current?.can_edit && setOpen(true);
    const opened = () => {
      if (current?.first_time && !offered.current) {
        offered.current = true;
        setOpen(true);
      }
    };
    window.addEventListener("eclipse-setup", ask);
    window.addEventListener("eclipse-opened", opened);
    return () => {
      window.removeEventListener("eclipse-setup", ask);
      window.removeEventListener("eclipse-opened", opened);
    };
  }, []);

  if (!open || !p || p.kind === "none") return null;
  return <EclipseSetup profile={p} kind={p.kind} onSaved={setCurrent} onClose={() => setOpen(false)} />;
}

function Words({ text }: { text: string }) {
  return (
    <>
      {text.split(" ").map((w, k) => (
        <span key={k}>
          <span className="es-w" style={{ animationDelay: `${180 + k * 42}ms` }}>{w}</span>{" "}
        </span>
      ))}
    </>
  );
}

function EclipseSetup({ profile, kind, onSaved, onClose }: {
  profile: EclipseProfile;
  kind: SetupKind;
  onSaved: (p: EclipseProfile) => void;
  onClose: () => void;
}) {
  const slides = useMemo(() => deck(kind, profile.first_time), [kind, profile.first_time]);
  const [answers, setAnswers] = useState<Answers>(() => starting(kind, profile.answers));
  const [i, setI] = useState(0);
  const [dir, setDir] = useState(1);
  const [leaving, setLeaving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [talking, setTalking] = useState(true);
  const [nod, setNod] = useState(0);
  const [popped, setPopped] = useState("");
  const [touched, setTouched] = useState<string[]>([]);
  const numRef = useRef<HTMLDivElement | null>(null);
  const st: Slide = slides[i];
  const questions = useMemo(() => slides.filter((s) => s.key), [slides]);
  const qi = questions.indexOf(st);

  // The panel's message box may still hold the cursor underneath; Enter here must not send a chat.
  useEffect(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
  }, []);

  // Eclipse talks while the headline arrives.
  useEffect(() => {
    setTalking(true);
    const t = window.setTimeout(() => setTalking(false), Math.min(1700, 300 + st.ask.split(" ").length * 70));
    return () => window.clearTimeout(t);
  }, [i, st.ask]);

  // The introduction is drafted from the answers so far, the first time its slide is reached.
  useEffect(() => {
    if (st.kind === "text" && st.key && !answers[st.key]) {
      setAnswers((a) => ({ ...a, [st.key as string]: pitchDraft(a) }));
    }
  }, [st, answers]);

  const move = useCallback((to: number, d: number) => {
    setDir(d);
    setLeaving(true);
    window.setTimeout(() => {
      setI(to);
      setLeaving(false);
      setNod(0);
      setPopped("");
      setTouched([]);
    }, 200);
  }, []);

  const skipSetup = useCallback(async () => {
    // "Not now" on a first visit is remembered, so the slides do not come back by themselves.
    if (profile.first_time) {
      try {
        onSaved((await agentApi.saveProfile({})).profile);
      } catch {
        /* nothing saved; it is offered again next time */
      }
    }
    onClose();
  }, [profile.first_time, onSaved, onClose]);

  const next = useCallback(async () => {
    if (saving || leaving) return;
    const last = slides[i + 1]?.kind === "done";
    if (last) {
      setSaving(true);
      try {
        onSaved((await agentApi.saveProfile(answers)).profile);
      } catch (e) {
        toast(e instanceof Error ? e.message : "Could not save your answers", "error");
        setSaving(false);
        return;
      }
      setSaving(false);
    }
    if (i < slides.length - 1) move(i + 1, 1);
  }, [saving, leaving, slides, i, answers, onSaved, move]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.key === "Escape") onClose();
      else if (e.key === "Enter" && tag !== "TEXTAREA" && st.kind !== "done") {
        e.preventDefault();
        void next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, onClose, st.kind]);

  const pick = (code: string) => {
    if (!st.key) return;
    const key = st.key;
    setNod((n) => n + 1);
    setPopped(code);
    setTouched((t) => (t.includes(code) ? t : [...t, code]));
    if (st.kind === "many") {
      setAnswers((a) => {
        const cur = Array.isArray(a[key]) ? (a[key] as string[]) : [];
        return { ...a, [key]: cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code] };
      });
      return;
    }
    setAnswers((a) => ({ ...a, [key]: code }));
    // A single choice with nothing else to fill moves on by itself.
    if (!st.input && slides[i + 1]?.kind !== "done") window.setTimeout(() => move(i + 1, 1), 420);
  };

  const onPointer = (e: React.PointerEvent) => {
    if (!numRef.current) return;
    const x = e.clientX / window.innerWidth - 0.5;
    const y = e.clientY / window.innerHeight - 0.5;
    numRef.current.style.transform = `translate(${-x * 26}px, ${-y * 16}px)`;
  };

  const mood: CompanionMood = saving ? "thinking" : st.kind === "done" ? "celebrate" : talking ? "speaking" : "listening";
  const words = st.ask.split(" ").length;
  let n = Math.round((180 + words * 42) / 70) + 1;
  const later = (step = 70) => ({ animationDelay: `${n++ * step}ms` });
  const value = st.key ? answers[st.key] : undefined;
  const isOn = (code: string) => (Array.isArray(value) ? value.includes(code) : value === code);
  const done = st.kind === "done";
  const rows = done ? summary(kind, answers) : [];

  return (
    <div
      className="es-stage fixed inset-0 z-[90] bg-surface text-ink flex flex-col overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Eclipse setup"
      onPointerMove={onPointer}
    >
      <div ref={numRef} className="es-num" aria-hidden="true">
        {qi >= 0 && <span key={i}>{String(qi + 1).padStart(2, "0")}</span>}
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close setup"
        className="absolute right-5 top-5 z-10 p-2 rounded-lg text-muted hover:text-ink hover:bg-surface-2"
      >
        <X size={18} />
      </button>

      <div className="relative flex-1 overflow-y-auto px-6 sm:px-12 lg:px-28 pt-10 lg:pt-16 pb-6">
        <div
          key={i}
          className={`es-slide max-w-[860px] ${dir < 0 ? "es-back" : ""} ${done ? "es-tight" : ""} ${leaving ? (dir < 0 ? "es-outb" : "es-out") : ""}`}
        >
          <div key={nod} className={`es-face w-fit ${nod ? "es-nod" : ""}`}>
            <CompanionAvatar mood={mood} size={done ? 76 : 104} interactive={false} gaze />
          </div>
          <h1 className="es-h1 mt-6"><Words text={st.ask} /></h1>
          {st.sub && <p className="es-in mt-4 max-w-[640px] text-[18px] text-muted" style={later()}>{st.sub}</p>}

          {st.kind === "say" && (
            <div className="es-in mt-9 flex flex-wrap items-center gap-2.5" style={later()}>
              <Button variant="ink" onClick={() => void next()}>{st.go}</Button>
              {profile.first_time && <Button variant="soft" onClick={() => void skipSetup()}>Not now</Button>}
            </div>
          )}

          {st.choices && (
            <div className="mt-9 flex flex-wrap gap-2.5 max-w-[780px]">
              {st.choices.map((c) => (
                <button
                  key={c.code}
                  type="button"
                  aria-pressed={isOn(c.code)}
                  onClick={() => pick(c.code)}
                  style={touched.includes(c.code) ? undefined : later(55)}
                  className={`es-chip ${popped === c.code ? "es-pop" : touched.includes(c.code) ? "" : "es-in"} rounded-full border px-5 py-3 text-[16.5px] ${
                    isOn(c.code)
                      ? "bg-accent text-on-accent border-accent font-semibold"
                      : "bg-surface text-ink border-line-3 hover:bg-surface-2 font-medium"
                  }`}
                >
                  {c.label}
                </button>
              ))}
              {st.locked && (
                <span className="es-in rounded-full bg-surface-3 px-5 py-3 text-[16.5px] text-muted" style={later(55)}>
                  {st.locked}, always
                </span>
              )}
            </div>
          )}

          {st.input && (
            <label className="es-in mt-7 block max-w-[520px]" style={later()}>
              <span className="mb-1.5 block text-[14px] text-muted">{st.input.label}</span>
              <input
                value={(() => {
                  const v = answers[st.input.key];
                  // "Or say it your own way" shows only words he typed, not the choice he ticked.
                  if (st.input.key === st.key && st.choices?.some((c) => c.code === v)) return "";
                  return typeof v === "string" ? v : "";
                })()}
                placeholder={st.input.placeholder}
                onChange={(e) => {
                  const key = st.input!.key;
                  setAnswers((a) => ({ ...a, [key]: e.target.value }));
                }}
                className="w-full h-12 rounded-xl border border-line-3 bg-surface px-4 text-[17px] text-ink placeholder:text-muted outline-none focus:border-ink"
              />
            </label>
          )}

          {st.kind === "text" && st.key && (
            <div className="es-in mt-7 max-w-[680px]" style={later()}>
              <textarea
                value={typeof value === "string" ? value : ""}
                onChange={(e) => {
                  const key = st.key as string;
                  setAnswers((a) => ({ ...a, [key]: e.target.value }));
                }}
                aria-label="How Eclipse introduces you"
                className="w-full min-h-[136px] rounded-xl border border-line-3 bg-surface px-4 py-3 text-[17px] leading-snug text-ink outline-none focus:border-ink"
              />
            </div>
          )}

          {done && (
            <>
              <div className="mt-7 grid gap-x-10 gap-y-4 max-w-[860px]" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))" }}>
                {rows.map((r) => (
                  <div key={r.label} className="es-in" style={later(110)}>
                    <span className="block text-[14px] text-muted">{r.label}</span>
                    {r.value}
                  </div>
                ))}
              </div>
              <div className="es-in mt-8 flex flex-wrap items-center gap-2.5" style={later()}>
                {kind === "company" ? (
                  <Button
                    variant="ink"
                    onClick={() => {
                      onClose();
                      window.dispatchEvent(new CustomEvent("eclipse-ask", { detail: { send: "Find 50 new supplier leads for me" } }));
                    }}
                  >
                    Find suppliers for me
                  </Button>
                ) : (
                  <Button variant="ink" onClick={onClose}>Done</Button>
                )}
                {kind === "company" && <Button variant="soft" onClick={onClose}>Done</Button>}
                <Button onClick={() => move(1, -1)}>Change an answer</Button>
              </div>
            </>
          )}
        </div>
      </div>

      {qi >= 0 && (
        <div className="relative flex flex-wrap items-center gap-x-4 gap-y-3 px-6 sm:px-12 lg:px-28 pt-4 pb-7">
          <div className="flex gap-1.5 flex-1 basis-40 max-w-[420px]" aria-hidden="true">
            {questions.map((_, k) => (
              <i key={k} className={`es-seg h-1 flex-1 rounded bg-ink/10 overflow-hidden ${k <= qi ? "es-seg-on" : ""}`} />
            ))}
          </div>
          <span className="text-[14px] text-muted">{qi + 1} of {questions.length}</span>
          <span className="flex-1" />
          <Button variant="soft" onClick={() => move(i - 1, -1)}>Back</Button>
          <Button variant="ink" disabled={saving} onClick={() => void next()}>
            {slides[i + 1]?.kind === "done" ? (saving ? "Saving" : "Finish") : "Next"}
          </Button>
          <span className="text-[13px] text-muted">or press Enter</span>
        </div>
      )}
    </div>
  );
}
