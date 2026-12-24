// R-441 company documents, full-scale PDF editor, rich text editor, and self-hosted DocuSign envelopes.
// Admin only (App.tsx gates the tab; the server refuses anyone else). Files and e-signature records
// live on the server, AES-256-GCM sealed in its database and included in the daily off-site backup;
// this computer also keeps a local mirror of every current version.
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Archive, Check, Copy, Download, FilePlus2, FileSignature, FileText, FolderOpen,
  Image as ImageIcon, Mail, PenLine, RefreshCw, RotateCcw, Search, Send, Settings2,
  ShieldAlert, Upload, X,
} from "lucide-react";
import { Button, PageActions } from "./ui";
import { toast } from "./Toast";
import StatusPill from "./StatusPill";
import { docsApi, type CompanyDoc, type EsignEnvelope } from "../lib/documentsApi";
import { api } from "../lib/api";
import { EinLock } from "./SettingsView";
// @ts-expect-error plain JS module shared byte-for-byte with the phone (www/docsign.js)
import { openDocEditor, openTextEditor, openEnvelopeBuilder, showSigningLinksModal, DOC_CATEGORIES, DOC_CHECKLIST, expiryState } from "../lib/docsign.js";

type Cat = { key: string; label: string };
type Slot = { key: string; category: string; label: string; hint: string };
const CATS = DOC_CATEGORIES as Cat[];
const SLOTS = DOC_CHECKLIST as Slot[];
const catLabel = (k: string) => CATS.find((c) => c.key === k)?.label || "Other";

const field = "field-input";

const current = (d: CompanyDoc) => d.versions.find((v) => v.version === d.current_version) || d.versions[0];
const isPdf = (d: CompanyDoc) => {
  const v = current(d);
  return v?.mime === "application/pdf" || /\.pdf$/i.test(v?.filename || "");
};
const isTextDoc = (d: CompanyDoc) => {
  const v = current(d);
  const m = (v?.mime || "").toLowerCase();
  return m === "text/html" || m === "text/plain" || m === "text/markdown" || /\.(html?|txt|md)$/i.test(v?.filename || "");
};
const size = (n: number) => (n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");
const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");

async function pdfLibs() {
  const [PDFLib, pdfjsLib, worker] = await Promise.all([
    import("pdf-lib"),
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjsLib.GlobalWorkerOptions.workerSrc = worker.default;
  return { PDFLib, pdfjsLib };
}

function plainTextToHtml(txt: string): string {
  return txt
    .split(/\r?\n\r?\n/)
    .map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>")}</p>`)
    .join("");
}

export default function DocumentsView() {
  const [docs, setDocs] = useState<CompanyDoc[] | null>(null);
  const [envelopes, setEnvelopes] = useState<EsignEnvelope[]>([]);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [upload, setUpload] = useState<{ file: File; slot: string } | null>(null);
  const [details, setDetails] = useState<CompanyDoc | null>(null);
  const [envDetails, setEnvDetails] = useState<EsignEnvelope | null>(null);
  const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [localCopy, setLocalCopy] = useState<{ folder: string; copied: number } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const quickPdfPicker = useRef<HTMLInputElement>(null);
  const pendingSlot = useRef("");
  // R-680: an EIN typed in (Settings, Company info) stands in for the IRS letter, for anyone without the paper.
  const [einSaved, setEinSaved] = useState(false);
  const [einOpen, setEinOpen] = useState(false);
  const loadEin = () => api.einLockStatus().then((s) => setEinSaved(s.locked || !!s.plain)).catch(() => {});
  useEffect(() => { loadEin(); }, []);

  const load = async () => {
    setError("");
    try {
      const [docList, envList] = await Promise.all([
        docsApi.list(),
        docsApi.listEnvelopes().catch(() => [] as EsignEnvelope[]),
      ]);
      setDocs(docList);
      setEnvelopes(envList);
      docsApi.mirror().then(setLocalCopy).catch(() => {});
    } catch (e) {
      setError(String(e));
      setDocs([]);
    }
  };
  useEffect(() => { load(); }, []);

  const live = useMemo(() => (docs || []).filter((d) => !d.archived), [docs]);
  const filled = useMemo(() => new Map(live.filter((d) => d.checklist_key).map((d) => [d.checklist_key, d])), [live]);
  const renewals = useMemo(() => live.filter((d) => expiryState(d.expires_on).tone), [live]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (docs || [])
      .filter((d) => d.archived === showArchived)
      .filter((d) => !needle || (d.title + " " + current(d)?.filename + " " + d.notes + " " + catLabel(d.category)).toLowerCase().includes(needle));
  }, [docs, q, showArchived]);

  const pick = (slot = "") => { pendingSlot.current = slot; picker.current?.click(); };

  const startEnvelopeOnDoc = async (docId: string, docTitle: string, preloadedBytes?: Uint8Array) => {
    setBusy(docId);
    try {
      const [bytes, libs] = await Promise.all([
        preloadedBytes ? Promise.resolve(preloadedBytes) : docsApi.file(docId),
        pdfLibs(),
      ]);
      setBusy("");
      const created = await openEnvelopeBuilder({
        bytes,
        title: docTitle,
        pdfjsLib: libs.pdfjsLib,
        onSend: (payload: Record<string, unknown>) => docsApi.createEnvelope({ ...payload, doc_id: docId }),
      });
      if (!created) return;
      await load();
      await showSigningLinksModal({ title: created.title || docTitle, recipients: created.recipients || [] });
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy("");
    }
  };

  const editPdfDoc = async (d: CompanyDoc) => {
    setBusy(d.id);
    try {
      const [bytes, libs] = await Promise.all([docsApi.file(d.id), pdfLibs()]);
      setBusy("");
      const res = await openDocEditor({
        bytes,
        filename: d.title,
        ...libs,
        getSignature: () => docsApi.signature(),
        drawSignature: (png: string) => docsApi.saveSignature(png),
        getInitials: () => docsApi.initials(),
        drawInitials: (png: string) => docsApi.saveInitials(png),
        onSendForSignature: true,
      });
      if (!res) return;
      setBusy(d.id);
      await docsApi.newVersion(d.id, res.bytes, res.signed ? "Edited and signed" : "Edited PDF");
      toast(`Saved as version ${d.current_version + 1}. Earlier versions are kept.`);
      await load();
      if (res.sendForSignature) {
        await startEnvelopeOnDoc(d.id, d.title, res.bytes);
      }
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy("");
    }
  };

  const quickOpenLocalPdf = async (file: File) => {
    try {
      const [ab, libs] = await Promise.all([file.arrayBuffer(), pdfLibs()]);
      const cleanTitle = file.name.replace(/\.pdf$/i, "") || "Document";
      const res = await openDocEditor({
        bytes: new Uint8Array(ab),
        filename: cleanTitle,
        ...libs,
        getSignature: () => docsApi.signature(),
        drawSignature: (png: string) => docsApi.saveSignature(png),
        getInitials: () => docsApi.initials(),
        drawInitials: (png: string) => docsApi.saveInitials(png),
        onSendForSignature: true,
      });
      if (!res) return;
      const uploaded = await docsApi.upload({
        title: cleanTitle,
        category: "contracts",
        checklistKey: "",
        filename: cleanTitle + ".pdf",
        bytes: res.bytes,
      });
      toast("Saved edited PDF to Documents");
      await load();
      if (res.sendForSignature) {
        await startEnvelopeOnDoc(uploaded.id, cleanTitle, res.bytes);
      }
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const createNewTextDocument = async () => {
    try {
      const libs = await pdfLibs();
      const res = await openTextEditor({
        title: "Untitled Document",
        html: "",
        PDFLib: libs.PDFLib,
        getSignature: () => docsApi.signature(),
        drawSignature: (png: string) => docsApi.saveSignature(png),
      });
      if (!res) return;
      const safeBase = (res.title || "Document").replace(/[^\w\s-]/g, "").trim() || "document";
      await docsApi.upload({
        title: res.title,
        category: "contracts",
        checklistKey: "",
        filename: safeBase + ".html",
        bytes: res.bytes,
      });
      if (res.action === "docusign" && res.pdfBytes) {
        const pdfCreated = await docsApi.upload({
          title: res.title + " (PDF)",
          category: "contracts",
          checklistKey: "",
          filename: safeBase + ".pdf",
          bytes: res.pdfBytes,
        });
        await load();
        await startEnvelopeOnDoc(pdfCreated.id, res.title, res.pdfBytes);
        return;
      }
      toast("Saved text document");
      await load();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const editExistingTextDocument = async (d: CompanyDoc) => {
    setBusy(d.id);
    try {
      const [bytes, libs] = await Promise.all([docsApi.file(d.id), pdfLibs()]);
      setBusy("");
      const v = current(d);
      const rawText = new TextDecoder().decode(bytes);
      const htmlContent = (v?.mime === "text/html" || /\.html?$/i.test(v?.filename || "")) ? rawText : plainTextToHtml(rawText);
      const res = await openTextEditor({
        title: d.title,
        html: htmlContent,
        PDFLib: libs.PDFLib,
        getSignature: () => docsApi.signature(),
        drawSignature: (png: string) => docsApi.saveSignature(png),
      });
      if (!res) return;
      setBusy(d.id);
      const safeBase = (res.title || d.title || "document").replace(/[^\w\s-]/g, "").trim() || "document";
      if (res.title && res.title !== d.title) {
        await docsApi.update(d.id, { title: res.title });
      }
      await docsApi.newVersion(d.id, res.bytes, "Edited text", safeBase + ".html");
      if (res.action === "docusign" && res.pdfBytes) {
        const pdfCreated = await docsApi.upload({
          title: res.title + " (PDF)",
          category: d.category || "contracts",
          checklistKey: "",
          filename: safeBase + ".pdf",
          bytes: res.pdfBytes,
        });
        await load();
        await startEnvelopeOnDoc(pdfCreated.id, res.title, res.pdfBytes);
        return;
      }
      toast(`Saved as version ${d.current_version + 1}`);
      await load();
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy("");
    }
  };

  const openEnvelopeAudit = async (env: EsignEnvelope) => {
    try {
      const full = await docsApi.getEnvelope(env.id);
      setEnvDetails(full);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const view = async (d: CompanyDoc) => {
    setBusy(d.id);
    try {
      const bytes = await docsApi.file(d.id);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: current(d)?.mime }));
      setPreview({ url, title: d.title });
    } catch (e) { toast(String(e), "error"); } finally { setBusy(""); }
  };

  const download = async (d: CompanyDoc, version = d.current_version) => {
    const v = d.versions.find((x) => x.version === version);
    const dest = await saveDialog({ defaultPath: v?.filename || d.title });
    if (!dest) return;
    try {
      await docsApi.saveAs(d.id, version, dest);
      toast("Saved");
    } catch (e) { toast(String(e), "error"); }
  };

  const setArchived = async (d: CompanyDoc, archived: boolean) => {
    try {
      await docsApi.archive(d.id, archived);
      toast(archived ? "Archived. Find it under Show archived." : "Restored");
      await load();
    } catch (e) { toast(String(e), "error"); }
  };

  if (docs === null) {
    return (
      <div className="min-w-0">
        <div className="skeleton h-5 w-80 rounded-md mb-6" />
        <div className="skeleton h-40 rounded-xl mb-4" />
        <div className="skeleton h-72 rounded-xl" />
      </div>
    );
  }

  return (
    <div className="min-w-0">
      <input ref={picker} type="file" className="hidden" accept="application/pdf,image/*,.docx,.xlsx,.txt,.html,.md"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) setUpload({ file: f, slot: pendingSlot.current }); }} />
      <input ref={quickPdfPicker} type="file" className="hidden" accept="application/pdf"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void quickOpenLocalPdf(f); }} />

      <PageActions>
        <Button icon={<RefreshCw size={14} />} onClick={load}>Refresh</Button>
        <Button icon={<FilePlus2 size={14} />} onClick={createNewTextDocument}>New text doc</Button>
        <Button icon={<PenLine size={14} />} onClick={() => quickPdfPicker.current?.click()}>Edit a PDF</Button>
        <Button variant="ink" icon={<Upload size={14} />} onClick={() => pick()}>Upload</Button>
      </PageActions>

      <p className="m-0 max-w-[700px] text-[14px] leading-5 text-muted">
        Full-scale PDF editor, word processor, company vault, and self-hosted DocuSign e-signatures. Edit existing text on any PDF, draft agreements from templates, or send multi-party signing links with tamper-evident audit certificates.
      </p>

      {error && <div className="mt-4 text-[13px] text-danger-ink bg-danger-bg rounded-lg px-3 py-2">{error}</div>}

      <div className="hsep mt-6" />

      {envelopes.length > 0 && (
        <>
          <section className="py-5 px-1" aria-label="DocuSign Envelopes">
            <div className="flex items-baseline justify-between gap-2 flex-wrap mb-3">
              <div className="text-[13px] font-medium text-ink">E-signature envelopes</div>
              <div className="text-[12px] text-muted">
                {envelopes.filter((e) => e.status === "pending").length} awaiting signature · {envelopes.filter((e) => e.status === "completed").length} completed
              </div>
            </div>
            <div className="flex flex-col">
              {envelopes.map((env, i) => {
                const signedCount = (env.recipients || []).filter((r) => r.status === "signed").length;
                const totalCount = (env.recipients || []).length;
                const matchedDoc = (docs || []).find((x) => x.id === env.doc_id);
                const tone = env.status === "completed" ? "success" : env.status === "pending" ? "warning" : "neutral";
                return (
                  <div key={env.id} className={`flex flex-wrap items-center gap-3 py-2.5 px-1 min-w-0 ${i > 0 ? "border-t border-line" : ""}`}>
                    <FileSignature size={16} className="flex-shrink-0 text-muted" />
                    <button onClick={() => openEnvelopeAudit(env)} className="flex-1 basis-40 min-w-0 text-left">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="truncate text-[14px] font-medium text-ink">{env.title}</span>
                        <StatusPill tone={tone}>{env.status}</StatusPill>
                      </div>
                      <div className="truncate mt-0.5 text-[12px] text-muted">
                        {signedCount} of {totalCount} signed · {(env.recipients || []).map((r) => `${r.name} (${r.status})`).join(", ")} · {day(env.created_at)}
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {env.status === "pending" && (
                        <Button size="sm" icon={<Copy size={12} />}
                          onClick={() => showSigningLinksModal({ title: env.title, recipients: env.recipients || [] })}>
                          Signing links
                        </Button>
                      )}
                      {env.status === "completed" && matchedDoc && (
                        <Button size="sm" icon={<Download size={12} />}
                          onClick={() => download(matchedDoc, env.signed_version || matchedDoc.current_version)}>
                          Signed PDF
                        </Button>
                      )}
                      <Button size="sm" onClick={() => openEnvelopeAudit(env)}>Audit trail</Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
          <div className="hsep" />
        </>
      )}

      {renewals.length > 0 && (
        <>
          <section className="py-5 px-1" aria-label="Needs renewal">
            <div className="mb-2 text-[13px] font-medium text-ink">Needs renewal</div>
            {renewals.map((d) => {
              const ex = expiryState(d.expires_on);
              return (
                <button key={d.id} onClick={() => setDetails(d)}
                  className="flex items-center gap-3 w-full h-10 px-2 rounded-lg text-left hover:bg-surface-2 transition-colors duration-150">
                  <span className="flex-1 min-w-0 truncate text-[14px] text-ink">{d.title}</span>
                  <StatusPill tone={ex.tone === "danger" ? "danger" : "warning"}>{ex.text}</StatusPill>
                </button>
              );
            })}
          </section>
          <div className="hsep" />
        </>
      )}

      <section className="py-5 px-1" aria-label="Papers a company keeps on file">
        <div className="flex items-baseline justify-between gap-2 flex-wrap mb-2">
          <div className="text-[13px] font-medium text-ink">Papers a company keeps on file</div>
          <div className="text-[12px] text-muted">{SLOTS.filter((s) => filled.has(s.key) || (s.key === "ein_letter" && einSaved)).length} of {SLOTS.length} on file</div>
        </div>
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-x-8">
          {SLOTS.map((s, i) => {
            const d = filled.get(s.key);
            const ein = s.key === "ein_letter";
            const typed = !d && ein && einSaved;
            return (
              <div key={s.key} className={`flex flex-wrap items-center gap-3 min-h-[56px] py-2 px-1 min-w-0 ${i > 0 ? "border-t border-line" : ""} ${i === 1 ? "xl:border-t-0" : ""}`}>
                {d || typed ? <Check size={16} className="flex-shrink-0 text-success-ink" /> : <FileText size={16} className="flex-shrink-0 text-faint" />}
                <div className="flex-1 basis-40 min-w-0">
                  <div className="truncate text-[14px] font-medium text-ink">{s.label}</div>
                  <div className="truncate text-[12px] text-muted">
                    {d ? d.title : typed ? "EIN typed in, no letter on file" : ein ? "No letter? Type the number instead. " + s.hint : s.hint}
                  </div>
                </div>
                {d
                  ? <Button size="sm" onClick={() => setDetails(d)}>Open</Button>
                  : typed
                    ? <div className="flex gap-2"><Button size="sm" onClick={() => setEinOpen(true)}>Open</Button><Button size="sm" icon={<Upload size={12} />} onClick={() => pick(s.key)}>Add letter</Button></div>
                    : ein
                      ? <div className="flex gap-2"><Button size="sm" onClick={() => setEinOpen(true)}>Type it</Button><Button size="sm" icon={<Upload size={12} />} onClick={() => pick(s.key)}>Add</Button></div>
                      : <Button size="sm" icon={<Upload size={12} />} onClick={() => pick(s.key)}>Add</Button>}
              </div>
            );
          })}
        </div>
      </section>

      <div className="hsep" />

      <section className="pt-5 px-1" aria-label="All documents">
        <div className="flex items-center gap-4 flex-wrap">
          <label className="ui-search flex-1 min-w-[200px] max-w-[360px]">
            <Search size={14} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search documents" aria-label="Search documents" style={{ width: "100%" }} />
          </label>
          <button role="checkbox" aria-checked={showArchived} onClick={() => setShowArchived(!showArchived)}
            className="inline-flex items-center gap-2 text-[13px] text-muted hover:text-ink transition-colors duration-150 select-none">
            <span className={`inline-grid place-items-center w-[18px] h-[18px] rounded-[5px] transition-colors duration-150 ${showArchived ? "bg-accent text-on-accent" : "ring-1 ring-inset ring-line-3"}`}>
              <Check size={12} className={`transition-opacity duration-150 ${showArchived ? "opacity-100" : "opacity-0"}`} />
            </span>
            Show archived
          </button>
          {localCopy && (
            <Button size="sm" className="ml-auto !border-transparent !text-muted" icon={<FolderOpen size={14} />}
              onClick={() => docsApi.openFolder().catch((e) => toast(String(e), "error"))}>
              Copy on this computer
            </Button>
          )}
        </div>

        {shown.length === 0 ? (
          <div className="py-[72px] text-center text-[14px] text-muted animate-fade-up">
            {showArchived ? "Nothing archived." : q ? "No document matches that search." : "No documents yet. Create a text document, edit a PDF, or upload a paper above."}
          </div>
        ) : (
          CATS.filter((c) => shown.some((d) => (CATS.some((x) => x.key === d.category) ? d.category : "other") === c.key)).map((c) => (
            <div key={c.key} className="mt-6 animate-fade-up">
              <div className="mb-1 pl-1 text-[13px] font-medium text-muted">{c.label}</div>
              {shown.filter((d) => (CATS.some((x) => x.key === d.category) ? d.category : "other") === c.key).map((d, i) => {
                const v = current(d);
                const ex = expiryState(d.expires_on);
                const Icon = v?.mime.startsWith("image/") ? ImageIcon : FileText;
                return (
                  <div key={d.id} className={`flex flex-wrap items-center gap-3 px-1 py-2.5 min-w-0 rounded-lg hover:bg-surface-2 transition-colors duration-150 ${i > 0 ? "border-t border-line" : ""}`}>
                    <Icon size={16} className="flex-shrink-0 text-muted" />
                    <button onClick={() => setDetails(d)} className="min-w-0 flex-1 basis-40 text-left">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate text-[14px] font-medium text-ink">{d.title}</span>
                        {ex.tone && <StatusPill tone={ex.tone === "danger" ? "danger" : "warning"}>{ex.text}</StatusPill>}
                      </div>
                      <div className="truncate mt-0.5 text-[12px] text-muted">
                        {v?.filename} · {v ? size(v.size) : ""} · version {d.current_version} · updated {day(d.updated_at)}
                        {!ex.tone && ex.text ? ` · ${ex.text}` : ""}
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {d.archived ? (
                        <Button variant="ink" size="sm" icon={<RotateCcw size={12} />} onClick={() => setArchived(d, false)}>Restore</Button>
                      ) : (
                        <>
                          {isPdf(d) && (
                            <>
                              <Button size="sm" disabled={busy === d.id} onClick={() => editPdfDoc(d)}
                                icon={busy === d.id ? <RefreshCw size={12} className="animate-spin" /> : <PenLine size={12} />}>
                                Edit PDF
                              </Button>
                              <Button size="sm" disabled={busy === d.id} onClick={() => startEnvelopeOnDoc(d.id, d.title)}
                                icon={<Send size={12} />}>
                                DocuSign
                              </Button>
                            </>
                          )}
                          {isTextDoc(d) && (
                            <Button size="sm" disabled={busy === d.id} onClick={() => editExistingTextDocument(d)}
                              icon={busy === d.id ? <RefreshCw size={12} className="animate-spin" /> : <PenLine size={12} />}>
                              Edit text
                            </Button>
                          )}
                          {v?.mime.startsWith("image/") && <Button size="sm" onClick={() => view(d)}>View</Button>}
                          <button onClick={() => download(d)} className="ui-ib" title="Download" aria-label="Download"><Download size={16} /></button>
                          <button onClick={() => setDetails(d)} className="ui-ib" title="Details and versions" aria-label="Details and versions"><Settings2 size={16} /></button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </section>

      {einOpen && (
        <Drawer title="Your EIN" sub="The same EIN as Settings, Company info. One saved number, locked under a password." onClose={() => { setEinOpen(false); loadEin(); }}>
          <EinLock startAdding onLocked={loadEin} />
          <p className="text-[12px] text-muted mt-4">The IRS letter can be added later. If it is lost, the IRS sends a copy (a 147C letter) when asked.</p>
        </Drawer>
      )}
      {upload && <UploadDrawer file={upload.file} slot={upload.slot} onClose={() => setUpload(null)} onDone={async () => { setUpload(null); await load(); }} />}
      {details && (
        <DetailsDrawer doc={details} onClose={() => setDetails(null)} onDownload={download} onArchive={(d) => { setDetails(null); setArchived(d, true); }}
          onSaved={async () => { setDetails(null); await load(); }} />
      )}
      {envDetails && (
        <EnvelopeDrawer
          envelope={envDetails}
          onClose={() => setEnvDetails(null)}
          onChanged={async () => {
            const refreshed = await docsApi.getEnvelope(envDetails.id).catch(() => null);
            if (refreshed) setEnvDetails(refreshed);
            await load();
          }}
        />
      )}
      {preview && (
        <ImagePreview url={preview.url} title={preview.title} onClose={() => { URL.revokeObjectURL(preview.url); setPreview(null); }} />
      )}
    </div>
  );
}

function Drawer({ title, sub, onClose, children }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const closing = useRef(false);
  useEffect(() => {
    const r = window.setTimeout(() => setOpen(true), 20);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", key);
    return () => { window.clearTimeout(r); window.removeEventListener("keydown", key); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    setOpen(false);
    window.setTimeout(onClose, 240);
  };
  return (
    <>
      <div className={`ui-scrim ${open ? "open" : ""}`} onClick={close} />
      <aside className={`ui-drawer ${open ? "open" : ""}`} role="dialog" aria-label={typeof title === "string" ? title : undefined}>
        <div className="ui-drawer-head">
          <div className="min-w-0 flex-1">
            <h2 className="m-0 truncate text-[18px] font-medium leading-[26px] text-ink">{title}</h2>
            {sub ? <div className="truncate mt-0.5 text-[12px] text-muted">{sub}</div> : null}
          </div>
          <button onClick={close} className="ui-ib" aria-label="Close"><X size={16} /></button>
        </div>
        <div className="ui-drawer-body">
          <DrawerClose.Provider value={close}>{children}</DrawerClose.Provider>
        </div>
      </aside>
    </>
  );
}
const DrawerClose = createContext<() => void>(() => {});

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="flex flex-col gap-1.5 min-w-0 text-[13px] font-medium text-muted">{label}{children}</label>
);

function SlotSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={field}>
      <option value="">None of these</option>
      {SLOTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
    </select>
  );
}

function CancelButton({ children = "Cancel" }: { children?: ReactNode }) {
  const close = useContext(DrawerClose);
  return <Button onClick={close}>{children}</Button>;
}

function UploadDrawer({ file, slot, onClose, onDone }: { file: File; slot: string; onClose: () => void; onDone: () => void }) {
  const slotDef = SLOTS.find((s) => s.key === slot);
  const [title, setTitle] = useState(slotDef?.label || file.name.replace(/\.[^.]+$/, ""));
  const [category, setCategory] = useState(slotDef?.category || "other");
  const [checklist, setChecklist] = useState(slot);
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (file.size > 25 * 1024 * 1024) { toast("Files over 25 MB can't be stored here.", "error"); return; }
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const r = await docsApi.upload({ title: title.trim() || file.name, category, checklistKey: checklist, filename: file.name, bytes });
      if (expires) await docsApi.update(r.id, { expires_on: expires });
      toast("Uploaded");
      onDone();
    } catch (e) { toast(String(e), "error"); setBusy(false); }
  };
  return (
    <Drawer title="Upload a document" sub={`${file.name} · ${size(file.size)}`} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <Field label="Title"><input className={field} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Category">
          <select className={field} value={category} onChange={(e) => setCategory(e.target.value)}>{CATS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select>
        </Field>
        <Field label="Counts as">
          <SlotSelect value={checklist} onChange={(v) => { setChecklist(v); const s = SLOTS.find((x) => x.key === v); if (s) setCategory(s.category); }} />
        </Field>
        <Field label="Renewal date (optional)"><input type="date" className={field} value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
        <div className="text-[12px] text-muted">Files over 25 MB can't be stored here.</div>
      </div>
      <div className="hsep mt-6" />
      <div className="flex items-center justify-end gap-2 mt-4">
        <CancelButton />
        <Button variant="ink" onClick={submit} disabled={busy}>{busy ? "Uploading" : "Upload"}</Button>
      </div>
    </Drawer>
  );
}

function DetailsDrawer({ doc, onClose, onDownload, onArchive, onSaved }: {
  doc: CompanyDoc; onClose: () => void; onDownload: (d: CompanyDoc, v: number) => void; onArchive: (d: CompanyDoc) => void; onSaved: () => void;
}) {
  const [f, setF] = useState({ title: doc.title, category: doc.category, checklist_key: doc.checklist_key, expires_on: doc.expires_on, notes: doc.notes });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await docsApi.update(doc.id, f); toast("Saved"); onSaved(); } catch (e) { toast(String(e), "error"); setBusy(false); }
  };
  return (
    <Drawer title={doc.title} sub={catLabel(doc.category)} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <Field label="Title"><input className={field} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Category">
          <select className={field} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select>
        </Field>
        <Field label="Renewal date"><input type="date" className={field} value={f.expires_on} onChange={(e) => setF({ ...f, expires_on: e.target.value })} /></Field>
        <Field label="Counts as"><SlotSelect value={f.checklist_key} onChange={(v) => setF({ ...f, checklist_key: v })} /></Field>
        <Field label="Notes">
          <textarea className={field + " h-20 resize-y"} rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Where the original is kept, who issued it, when to renew." />
        </Field>
      </div>
      <div className="mt-7">
        <div className="mb-1 text-[13px] font-medium text-ink">Versions</div>
        {doc.versions.map((v, i) => (
          <div key={v.version} className={`flex items-center gap-3 min-h-[52px] py-2 px-1 ${i > 0 ? "border-t border-line" : ""}`}>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] text-ink">Version {v.version}{v.version === doc.current_version ? " (current)" : ""} · {v.note || "Uploaded"}</div>
              <div className="truncate mt-0.5 text-[12px] text-muted">{v.filename} · {size(v.size)} · {day(v.created_at)}{v.created_by ? ` · ${v.created_by}` : ""}</div>
            </div>
            <button onClick={() => onDownload(doc, v.version)} className="ui-ib" title="Download this version" aria-label="Download this version"><Download size={16} /></button>
          </div>
        ))}
      </div>
      <div className="hsep mt-6" />
      <div className="flex flex-wrap items-center gap-2 mt-4">
        {!doc.archived && <Button icon={<Archive size={14} />} onClick={() => onArchive(doc)}>Archive</Button>}
        <span className="flex-1" />
        <CancelButton />
        <Button variant="ink" onClick={save} disabled={busy}>{busy ? "Saving" : "Save"}</Button>
      </div>
    </Drawer>
  );
}

function EnvelopeDrawer({ envelope, onClose, onChanged }: { envelope: EsignEnvelope; onClose: () => void; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast("Signing link copied");
    } catch {
      toast("Could not copy link", "error");
    }
  };

  const sendReminder = async () => {
    setBusy(true);
    try {
      const r = await docsApi.remindEnvelope(envelope.id);
      toast(r.sent > 0 ? `Sent ${r.sent} email reminder(s)` : "No pending signer emails configured; copy links directly below.");
      onChanged();
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const voidEnv = async () => {
    const reason = window.prompt("Reason for voiding this envelope (optional):");
    if (reason === null) return;
    setBusy(true);
    try {
      await docsApi.voidEnvelope(envelope.id, reason);
      toast("Envelope voided");
      onChanged();
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer title={envelope.title} sub={`Status: ${envelope.status.toUpperCase()} · Created ${day(envelope.created_at)}`} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <div>
          <div className="mb-2 text-[13px] font-medium text-ink">Signers</div>
          {(envelope.recipients || []).map((r, idx) => (
            <div key={r.id} className={`flex flex-wrap items-center gap-2 py-2.5 ${idx > 0 ? "border-t border-line" : ""}`}>
              <div className="flex-1 basis-40 min-w-0">
                <div className="text-[13.5px] font-medium text-ink">{r.name} ({r.role || "Signer"})</div>
                <div className="text-[12px] text-muted truncate">
                  {r.email || "Direct link"} · {r.status}
                  {r.signed_at ? ` · Signed ${day(r.signed_at)}` : ""}
                  {r.signer_ip ? ` · IP ${r.signer_ip}` : ""}
                </div>
              </div>
              {r.signing_url && envelope.status === "pending" && r.status !== "signed" && (
                <Button size="sm" icon={<Copy size={12} />} onClick={() => copyLink(r.signing_url)}>Copy link</Button>
              )}
            </div>
          ))}
        </div>

        <div className="hsep" />

        <div>
          <div className="mb-2 text-[13px] font-medium text-ink">Audit trail</div>
          {(envelope.events || []).length === 0 ? (
            <div className="text-[12px] text-muted">No audit events recorded yet.</div>
          ) : (
            (envelope.events || []).map((ev, idx) => (
              <div key={ev.id} className={`py-2 text-[12px] ${idx > 0 ? "border-t border-line" : ""}`}>
                <div className="font-medium text-ink">{ev.kind.toUpperCase()} · {ev.actor || "System"}</div>
                <div className="text-muted">{ev.detail}{ev.ip ? ` · IP ${ev.ip}` : ""} · {new Date(ev.created_at).toLocaleString()}</div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="hsep mt-6" />
      <div className="flex flex-wrap items-center gap-2 mt-4">
        {envelope.status === "pending" && (
          <>
            <Button icon={<Mail size={14} />} disabled={busy} onClick={sendReminder}>Remind</Button>
            <Button icon={<ShieldAlert size={14} />} disabled={busy} onClick={voidEnv}>Void</Button>
          </>
        )}
        <span className="flex-1" />
        <CancelButton>Close</CancelButton>
      </div>
    </Drawer>
  );
}

function ImagePreview({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { const r = window.setTimeout(() => setOpen(true), 20); return () => window.clearTimeout(r); }, []);
  const close = () => { setOpen(false); window.setTimeout(onClose, 180); };
  return (
    <>
      <div className={`ui-scrim ${open ? "open" : ""}`} style={{ zIndex: 48 }} onClick={close} />
      <div role="dialog" aria-label="Image preview"
        className="fixed left-1/2 top-1/2 z-[49] rounded-2xl bg-surface p-3 shadow-xl ring-1 ring-line-3"
        style={{ width: "min(720px, calc(100% - 32px))", maxHeight: "88vh", opacity: open ? 1 : 0,
                 transform: open ? "translate(-50%, -50%)" : "translate(-50%, -47%) scale(0.98)",
                 transition: "opacity 180ms var(--ease), transform 240ms var(--ease)" }}>
        <img src={url} alt={title} className="block max-w-full mx-auto rounded-lg" style={{ maxHeight: "calc(88vh - 76px)" }} />
        <div className="flex items-center justify-between mt-2.5 text-[13px]">
          <span className="text-[12px] text-muted">Click outside to close</span>
          <Button size="sm" onClick={close}>Close</Button>
        </div>
      </div>
    </>
  );
}
