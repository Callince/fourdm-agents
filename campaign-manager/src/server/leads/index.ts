import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, tx } from "../db";
import { bad, conflict, notFound, unprocessable } from "../http";
import { PyError, runPy } from "../py";
import { LLMUnavailable, runLLM } from "../llm";
import type { Batch, Candidate, Dataset, Features, LeadProfile, Metrics, Model, ModelLite, Overview, Progress, Reason, ScoredRow, TrainConfig, TrainResult, ValueRole } from "./types";

/**
 * Lead classification (the separate ML dashboard).
 *
 * Everything numeric comes out of python/pcm/leads (scikit-learn) and is stored as returned — this module only
 * moves files, rows and job state. A model is `ready` only when Python measured held-out accuracy ≥ the target;
 * otherwise it is stored as `below_target` together with the diagnosis. Nothing here can turn one into the other.
 */

export const LEAD_EXTS = [".xlsx", ".xlsm", ".xls", ".csv", ".tsv", ".txt", ".docx", ".pptx", ".pdf"];
export const MAX_UPLOAD_BYTES = 60 * 1024 * 1024;
const SCORE_LIMIT = 20_000;

const dirFor = (kind: "uploads" | "leads" | "models", tenantId: string) => {
  const d = path.join(DATA_DIR, kind, tenantId);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const pyMessage = (e: unknown) => (e instanceof PyError ? e.message.replace(/^(ValueError|RuntimeError|Exception): /, "") : (e as Error).message);

// ───────────────────────── uploads ─────────────────────────

/** Store an uploaded file under data/uploads/<tenantId>/ and return where it went. */
export async function saveUpload(tenantId: string, file: File): Promise<{ path: string; filename: string; size: number; mime: string }> {
  const ext = path.extname(file.name || "").toLowerCase();
  if (!LEAD_EXTS.includes(ext)) throw bad(`“${file.name}” is not a supported file type`, "Upload .xlsx, .csv, .docx, .pptx or .pdf.");
  if (file.size > MAX_UPLOAD_BYTES) throw bad(`“${file.name}” is ${(file.size / 1e6).toFixed(0)} MB — the limit is ${MAX_UPLOAD_BYTES / 1e6} MB`, "Export only the lead table, or split the file.");
  if (file.size === 0) throw bad(`“${file.name}” is empty`);
  const safe = path.basename(file.name).replace(/[^\w.\- ]+/g, "_").slice(-120);
  const dest = path.join(dirFor("uploads", tenantId), `${Date.now().toString(36)}-${safe}`);
  await fs.promises.writeFile(dest, Buffer.from(await file.arrayBuffer()));
  return { path: dest, filename: file.name, size: file.size, mime: file.type || "application/octet-stream" };
}

function foundMessage(p: LeadProfile): string {
  const t = p.targets.find((x) => x.candidate);
  const parts = [`Read ${p.rows.toLocaleString("en-IN")} leads × ${p.n_columns} columns from ${p.source.used}${p.source.header_row ? ` (header on row ${p.source.header_row})` : ""}.`];
  if (t) {
    const pos = t.values.filter((v) => v.suggest === "positive").reduce((s, v) => s + v.count, 0);
    const neg = t.values.filter((v) => v.suggest === "negative").reduce((s, v) => s + v.count, 0);
    const open = t.values.filter((v) => v.suggest === "open").reduce((s, v) => s + v.count, 0);
    parts.push(`Outcome column looks like “${t.column}”: ${pos.toLocaleString("en-IN")} qualified, ${neg.toLocaleString("en-IN")} not, ${open.toLocaleString("en-IN")} still open — confirm this on the Lead classification page before training.`);
  } else {
    parts.push("No outcome column (Status / Stage / Qualified…) was recognised — pick it on the Lead classification page; without one nothing can be learned.");
  }
  if (p.source.kind === "pdf") parts.push("PDF tables are reconstructed best-effort — check the row count.");
  return parts.join(" ");
}

/** Parse + profile a stored file and create its lead_datasets row. */
export async function ingestLeadFile(tenantId: string, o: { path: string; name: string; campaignId?: string | null; documentId?: string | null; synthetic?: boolean }): Promise<{ datasetId: string; profile: LeadProfile; message: string }> {
  const outCsv = path.join(dirFor("leads", tenantId), `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}.csv`);
  let profile: LeadProfile;
  try {
    profile = await runPy<LeadProfile>("leads_ingest", { path: o.path, out_csv: outCsv }, { timeoutMs: 180_000 });
  } catch (e) {
    throw unprocessable(pyMessage(e), "The leads database must be a table: one row per lead, a header row, and a column recording how each lead ended.");
  }
  if (o.synthetic) profile.synthetic = true;
  const t = profile.targets.find((x) => x.candidate) ?? null;
  const roles: Record<string, ValueRole> = {};
  if (t) for (const v of t.values) roles[v.value] = v.suggest;
  const row = await tx([tenantId], (q) =>
    q.one<{ id: string }>(
      `insert into lead_datasets (tenant_id, campaign_id, document_id, name, path, rows, columns, target_col, positive_values, value_roles, profile, source, status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'profiled') returning id`,
      [tenantId, o.campaignId ?? null, o.documentId ?? null, o.name, outCsv, profile.rows, JSON.stringify(profile.columns.map((c) => ({ name: c.name, type: c.type, pii: c.pii }))),
        t?.column ?? null, JSON.stringify(t?.positive ?? []), JSON.stringify(roles), JSON.stringify(profile), JSON.stringify(profile.source)],
    ));
  return { datasetId: row!.id, profile, message: foundMessage(profile) };
}

/**
 * Cross-slice entry point: called after a kind='leads' document upload (documents.path is the stored file).
 * Never throws for a bad file — the message says plainly what was (not) found.
 */
export async function registerLeadDocument(tenantId: string, documentId: string): Promise<{ datasetId: string | null; message: string }> {
  const doc = await tx([tenantId], (q) => q.one<{ id: string; filename: string; path: string; campaign_id: string | null; kind: string }>(
    `select id, filename, path, campaign_id, kind from documents where id = $1`, [documentId]));
  if (!doc) return { datasetId: null, message: "The uploaded document could not be found." };
  if (!fs.existsSync(doc.path)) return { datasetId: null, message: `The stored file for “${doc.filename}” is missing on disk.` };
  const existing = await tx([tenantId], (q) => q.one<{ id: string; profile: LeadProfile }>(`select id, profile from lead_datasets where document_id = $1 order by created_at desc limit 1`, [documentId]));
  if (existing) return { datasetId: existing.id, message: foundMessage(existing.profile) };
  try {
    const r = await ingestLeadFile(tenantId, { path: doc.path, name: doc.filename, campaignId: doc.campaign_id, documentId });
    return { datasetId: r.datasetId, message: r.message };
  } catch (e) {
    return { datasetId: null, message: `Couldn't read a leads table from “${doc.filename}”: ${(e as Error).message}` };
  }
}

// ───────────────────────── datasets ─────────────────────────

const DS_COLS = `id, name, rows, target_col, value_roles, status, created_at, campaign_id`;

export async function getDataset(tenantId: string, id: string): Promise<Dataset & { path: string }> {
  const d = await tx([tenantId], (q) => q.one<Dataset & { path: string }>(`select ${DS_COLS}, profile, path from lead_datasets where id = $1`, [id]));
  if (!d) throw notFound("Dataset");
  return d;
}

export async function updateDatasetTarget(tenantId: string, id: string, target: string | null, roles: Record<string, ValueRole>) {
  const d = await getDataset(tenantId, id);
  if (target && !d.profile.columns.some((c) => c.name === target)) throw bad(`Column “${target}” is not in this dataset`);
  const pos = Object.entries(roles).filter(([, r]) => r === "positive").map(([v]) => v);
  await tx([tenantId], (q) => q.q(`update lead_datasets set target_col = $2, value_roles = $3, positive_values = $4 where id = $1`, [id, target, JSON.stringify(roles), JSON.stringify(pos)]));
}

export async function deleteDataset(tenantId: string, id: string) {
  const d = await getDataset(tenantId, id);
  const models = await tx([tenantId], async (q) => {
    const training = await q.one(`select 1 from lead_models where dataset_id = $1 and status = 'training'`, [id]);
    if (training) throw conflict("A model is training on this dataset", "Wait for it to finish, then delete.");
    const ms = await q.q<{ id: string }>(`select id from lead_models where dataset_id = $1`, [id]);
    await q.q(`delete from lead_datasets where id = $1`, [id]);
    return ms;
  });
  fs.promises.rm(d.path, { force: true }).catch(() => {});
  for (const m of models) fs.promises.rm(path.join(dirFor("models", tenantId), m.id), { recursive: true, force: true }).catch(() => {});
}

// ───────────────────────── training (background job) ─────────────────────────

type Job = { progress: Progress; done: Promise<void> };
const g = globalThis as unknown as { __pcmLeadJobs?: Map<string, Job> };
const jobs = (g.__pcmLeadJobs ??= new Map());

type PyTrain = TrainResult & { status: "ready" | "below_target"; algo: string; target_accuracy: number; metrics: Metrics; candidates: Candidate[]; features: Features; model_path: string };

function rolesToLists(roles: Record<string, ValueRole>) {
  const pick = (r: ValueRole) => Object.entries(roles).filter(([, x]) => x === r).map(([v]) => v);
  return { positive: pick("positive"), negative: pick("negative"), open: pick("open") };
}

/** Insert the lead_models row (status 'training') and return its id. One training per brand at a time. */
export async function createTraining(tenantId: string, datasetId: string, cfg: TrainConfig): Promise<string> {
  const ds = await getDataset(tenantId, datasetId);
  if (!ds.profile.columns.some((c) => c.name === cfg.target)) throw bad(`Outcome column “${cfg.target}” is not in this dataset`);
  const { positive, negative } = rolesToLists(cfg.roles);
  if (!positive.length) throw bad("Mark at least one outcome value as Qualified", "Click a value chip to change what it means.");
  if (!negative.length) throw bad("Mark at least one outcome value as Not qualified", "A classifier needs both outcomes to learn the difference.");
  if (!(cfg.targetAccuracy >= 0.5 && cfg.targetAccuracy <= 1)) throw bad("Target accuracy must be between 50% and 100%");
  await reapStale(tenantId);
  const id = await tx([tenantId], async (q) => {
    const busy = await q.one<{ id: string }>(`select id from lead_models where status = 'training' limit 1`);
    if (busy) throw conflict("A model is already training for this brand", "Wait for it to finish — it usually takes one to three minutes.");
    await q.q(`update lead_datasets set target_col = $2, value_roles = $3, positive_values = $4 where id = $1`, [datasetId, cfg.target, JSON.stringify(cfg.roles), JSON.stringify(positive)]);
    const progress: Progress = { step: 0, total: 12, label: "Queued", log: [], startedAt: new Date().toISOString() };
    const r = await q.one<{ id: string }>(
      `insert into lead_models (tenant_id, dataset_id, status, target_accuracy, config, progress) values ($1,$2,'training',$3,$4,$5) returning id`,
      [tenantId, datasetId, cfg.targetAccuracy, JSON.stringify(cfg), JSON.stringify(progress)]);
    return r!.id;
  });
  return id;
}

/** Run the training for a 'training' row to completion. Resolves when the row has its final status; never rejects. */
export function runTraining(tenantId: string, modelId: string): Promise<void> {
  const existing = jobs.get(modelId);
  if (existing) return existing.done;
  const progress: Progress = { step: 0, total: 12, label: "Starting the Python engine", log: [], startedAt: new Date().toISOString() };
  let lastFlush = 0;
  const flush = (force = false) => {
    if (!force && Date.now() - lastFlush < 2500) return;
    lastFlush = Date.now();
    tx([tenantId], (q) => q.q(`update lead_models set progress = $2 where id = $1 and status = 'training'`, [modelId, JSON.stringify(progress)])).catch(() => {});
  };
  const done = (async () => {
    try {
      const m = await tx([tenantId], (q) => q.one<{ dataset_id: string; config: TrainConfig; target_accuracy: number }>(`select dataset_id, config, target_accuracy from lead_models where id = $1`, [modelId]));
      if (!m) throw new Error("model row not found");
      const ds = await getDataset(tenantId, m.dataset_id);
      const cfg = m.config;
      const lists = rolesToLists(cfg.roles);
      const modelDir = path.join(dirFor("models", tenantId), modelId);
      const out = await runPy<PyTrain>("leads_train", {
        csv: ds.path, target: cfg.target, positive_values: lists.positive, negative_values: lists.negative, open_values: lists.open,
        target_accuracy: m.target_accuracy, model_dir: modelDir, force_keep: cfg.forceKeep ?? [], exclude_columns: cfg.exclude ?? [],
        ...(process.env.PCM_LEADS_FAST === "1" ? { n_estimators: 60, search_iter: 2, cv_folds: 3, importance_repeats: 2 } : {}),
      }, {
        timeoutMs: 20 * 60_000,
        onLog: (line) => {
          const s = /^\[(\d+)\/(\d+)\]\s*(.*)$/.exec(line);
          if (s) { progress.step = Number(s[1]); progress.total = Number(s[2]); progress.label = s[3]; }
          if (!/^Traceback|^\s+File "|^\s{4,}\S+\(/.test(line)) progress.log.push(line);
          if (progress.log.length > 120) progress.log.splice(0, progress.log.length - 120);
          flush();
        },
      });
      const { metrics, candidates, features, status, algo, model_path, ...rest } = out;
      progress.step = progress.total; progress.label = "Done";
      await tx([tenantId], async (q) => {
        const active = await q.one<{ id: string; status: string }>(`select id, status from lead_models where active limit 1`);
        // The first finished model becomes the active one; a later model replaces it only by meeting its target when the active one did not.
        const activate = !active || (status === "ready" && active.status !== "ready");
        if (activate && active) await q.q(`update lead_models set active = false where active`);
        await q.q(
          `update lead_models set status = $2, algo = $3, metrics = $4, features = $5, candidates = $6, result = $7, path = $8, progress = $9, active = $10, error = null, finished_at = now() where id = $1`,
          [modelId, status, algo, JSON.stringify(metrics), JSON.stringify(features), JSON.stringify(candidates), JSON.stringify(rest), model_path, JSON.stringify(progress), activate]);
        await q.q(`update lead_datasets set status = 'trained' where id = $1`, [m.dataset_id]);
      });
    } catch (e) {
      const msg = pyMessage(e);
      progress.label = "Failed";
      await tx([tenantId], (q) => q.q(`update lead_models set status = 'error', error = $2, progress = $3, finished_at = now() where id = $1`, [modelId, msg, JSON.stringify(progress)])).catch(() => {});
    } finally {
      jobs.delete(modelId);
    }
  })();
  jobs.set(modelId, { progress, done });
  return done;
}

/** Start training in the background; poll getModel(id) for status. */
export async function startTraining(tenantId: string, datasetId: string, cfg: TrainConfig): Promise<{ modelId: string }> {
  const modelId = await createTraining(tenantId, datasetId, cfg);
  void runTraining(tenantId, modelId);
  return { modelId };
}

/** A 'training' row whose job is not in this process and is older than 25 minutes was interrupted by a restart. */
async function reapStale(tenantId: string) {
  const rows = await tx([tenantId], (q) => q.q<{ id: string }>(`select id from lead_models where status = 'training' and created_at < now() - interval '25 minutes'`));
  const dead = rows.filter((r) => !jobs.has(r.id));
  if (dead.length) await tx([tenantId], (q) => q.q(`update lead_models set status = 'error', error = 'Training was interrupted (the server restarted before it finished). Train again.', finished_at = now() where id = any($1::uuid[])`, [dead.map((d) => d.id)]));
}

// ───────────────────────── models ─────────────────────────

export async function getModel(tenantId: string, id: string): Promise<Model> {
  const m = await tx([tenantId], (q) => q.one<Model>(
    `select m.id, m.dataset_id, d.name dataset_name, m.status, m.algo, m.target_accuracy::float target_accuracy, m.active, m.error, m.created_at, m.finished_at,
            m.config, m.progress, m.metrics, m.features, m.candidates, m.result, m.explanation
     from lead_models m left join lead_datasets d on d.id = m.dataset_id where m.id = $1`, [id]));
  if (!m) throw notFound("Model");
  const live = jobs.get(id);
  if (live && m.status === "training") m.progress = live.progress;
  return m;
}

export async function activateModel(tenantId: string, id: string) {
  const m = await getModel(tenantId, id);
  if (m.status !== "ready" && m.status !== "below_target") throw bad("Only a finished model can be made active");
  await tx([tenantId], async (q) => {
    await q.q(`update lead_models set active = false where active`);
    await q.q(`update lead_models set active = true where id = $1`, [id]);
  });
}

export async function deleteModel(tenantId: string, id: string) {
  const m = await getModel(tenantId, id);
  if (m.status === "training" && jobs.has(id)) throw conflict("This model is still training", "Wait for it to finish, then delete.");
  await tx([tenantId], (q) => q.q(`delete from lead_models where id = $1`, [id]));
  fs.promises.rm(path.join(dirFor("models", tenantId), id), { recursive: true, force: true }).catch(() => {});
}

// ───────────────────────── scoring ─────────────────────────

type PyScore = {
  rows: { row: Record<string, unknown>; probability: number; label: string; band: string; reasons: Reason[] }[];
  summary: { rows: number; qualified: number; qualified_rate: number | null; mean_probability: number; bands: Record<string, number>; threshold: number };
  warnings: string[]; missing_columns: string[]; extra_columns: string[]; unseen: Record<string, { rows: number; examples: string[] }>; reason_method: string;
  model: { algo_label?: string; status?: string; holdout?: { accuracy: number; baseline: number; n: number } };
};

/** Score a stored file or pasted rows with a model (default: the active one) and keep the batch. */
export async function scoreLeads(tenantId: string, o: { modelId?: string | null; path?: string; rows?: Record<string, unknown>[]; name: string; source?: "upload" | "paste" | "demo"; at?: string }): Promise<Batch> {
  const model = await tx([tenantId], (q) => q.one<{ id: string; path: string | null; status: string; features: Features | null }>(
    o.modelId ? `select id, path, status, features from lead_models where id = $1` : `select id, path, status, features from lead_models where active order by created_at desc limit 1`, o.modelId ? [o.modelId] : []));
  if (!model) throw o.modelId ? notFound("Model") : bad("No active model yet", "Train a model on your past leads first.");
  if (!model.path || !fs.existsSync(model.path)) throw bad("This model has no saved file", "Train it again.");
  if (!o.path && !o.rows?.length) throw bad("Nothing to score", "Upload a file or paste rows with a header line.");
  let out: PyScore;
  try {
    out = await runPy<PyScore>("leads_score", { model_path: model.path, ...(o.path ? { path: o.path } : { rows: o.rows }), limit: SCORE_LIMIT }, { timeoutMs: 10 * 60_000 });
  } catch (e) {
    throw unprocessable(pyMessage(e), "New leads need the same column names as the file the model was trained on (the outcome column is not needed).");
  }
  const kinds = new Map((model.features?.report ?? []).map((r) => [r.column, r.type]));
  const columns = out.rows.length ? Object.keys(out.rows[0].row) : [];
  const pii: Record<string, string> = {};
  for (const c of columns) {
    if (/e_?mail/.test(c)) pii[c] = "email";
    else if (/(phone|mobile|whatsapp|contact_no|contact_number)/.test(c)) pii[c] = "phone";
    else if (kinds.get(c) === "pii" || /^(name|full_name|first_name|last_name|customer_name|lead_name)$/.test(c)) pii[c] = "name";
  }
  const summary = { ...out.summary, warnings: out.warnings, missing_columns: out.missing_columns, extra_columns: out.extra_columns, unseen: out.unseen, reason_method: out.reason_method, model: out.model, pii, columns };
  const batch = await tx([tenantId], async (q) => {
    const b = await q.one<Batch>(
      `insert into lead_batches (tenant_id, model_id, name, source, rows, qualified, summary, created_at) values ($1,$2,$3,$4,$5,$6,$7, coalesce($8::timestamptz, now()))
       returning id, model_id, name, source, rows, qualified, summary, created_at`,
      [tenantId, model.id, o.name.slice(0, 160), o.source ?? "upload", out.summary.rows, out.summary.qualified, JSON.stringify(summary), o.at ?? null]);
    for (let i = 0; i < out.rows.length; i += 1000) {
      const chunk = out.rows.slice(i, i + 1000).map((r, j) => ({ row_no: i + j + 1, row: r.row, label: r.label, band: r.band, probability: r.probability, reasons: r.reasons }));
      await q.q(
        `insert into lead_scores (tenant_id, model_id, batch_id, batch, row_no, row, label, band, probability, reasons, created_at)
         select $1, $2, $3, $4, x.row_no, x.row, x.label, x.band, x.probability, x.reasons, coalesce($6::timestamptz, now())
         from jsonb_to_recordset($5::jsonb) as x(row_no int, row jsonb, label text, band text, probability float8, reasons jsonb)`,
        [tenantId, model.id, b!.id, o.name.slice(0, 160), JSON.stringify(chunk), o.at ?? null]);
    }
    return b!;
  });
  await tx([tenantId], (q) => q.q(`analyze lead_scores`)).catch(() => {});
  return batch;
}

const maskValue = (v: unknown, kind: string): unknown => {
  if (v == null || v === "") return v;
  const s = String(v);
  if (kind === "email") { const [a, b] = s.split("@"); return b ? `${a.slice(0, 1)}***@${b}` : `${s.slice(0, 1)}***`; }
  if (kind === "phone") { const d = s.replace(/\D/g, ""); return d.length >= 6 ? `${d.slice(0, 2)}${"*".repeat(Math.max(2, d.length - 4))}${d.slice(-2)}` : "*".repeat(d.length); }
  return s.split(/\s+/).slice(0, 3).map((p) => `${p.slice(0, 1)}***`).join(" ");
};

export async function getBatch(tenantId: string, id: string, f: { label?: string; band?: string; q?: string; limit?: number; offset?: number; reveal?: boolean } = {}) {
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 500);
  const offset = Math.max(f.offset ?? 0, 0);
  return tx([tenantId], async (q) => {
    const batch = await q.one<Batch>(`select id, model_id, name, source, rows, qualified, summary, created_at from lead_batches where id = $1`, [id]);
    if (!batch) throw notFound("Batch");
    const where = [`batch_id = $1`];
    const params: unknown[] = [id];
    if (f.label === "Qualified" || f.label === "Not qualified") { params.push(f.label); where.push(`label = $${params.length}`); }
    if (f.band && ["Hot", "Warm", "Cold"].includes(f.band)) { params.push(f.band); where.push(`band = $${params.length}`); }
    if (f.q?.trim()) { params.push(`%${f.q.trim().replace(/[%_\\]/g, (m) => "\\" + m)}%`); where.push(`row::text ilike $${params.length}`); }
    const total = await q.one<{ n: number }>(`select count(*)::int n from lead_scores where ${where.join(" and ")}`, params);
    const rows = await q.q<ScoredRow>(
      `select row_no, row, label, band, probability::float probability, reasons from lead_scores where ${where.join(" and ")} order by probability desc, row_no limit ${limit} offset ${offset}`, params);
    const pii = batch.summary.pii ?? {};
    if (!f.reveal) for (const r of rows) for (const [c, k] of Object.entries(pii)) if (c in r.row) r.row[c] = maskValue(r.row[c], k);
    const hist = await q.q<{ bucket: number; n: number }>(`select least(floor(probability * 10)::int, 9) bucket, count(*)::int n from lead_scores where batch_id = $1 group by 1 order by 1`, [id]);
    return { batch, rows, total: total?.n ?? 0, limit, offset, histogram: Array.from({ length: 10 }, (_, i) => ({ bucket: `${i * 10}–${i * 10 + 10}%`, n: hist.find((h) => h.bucket === i)?.n ?? 0 })) };
  });
}

const csvCell = (v: unknown) => {
  if (v == null) return "";
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d[\d\s.,()-]*$/.test(s)) s = "'" + s;      // spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Scored leads as CSV (full values — this is the brand's own data, exported by someone on the brand). */
export async function batchCsv(tenantId: string, id: string): Promise<{ filename: string; csv: string }> {
  const { batch, rows } = await tx([tenantId], async (q) => {
    const batch = await q.one<Batch>(`select id, model_id, name, source, rows, qualified, summary, created_at from lead_batches where id = $1`, [id]);
    if (!batch) throw notFound("Batch");
    const rows = await q.q<ScoredRow>(`select row_no, row, label, band, probability::float probability, reasons from lead_scores where batch_id = $1 order by probability desc, row_no`, [id]);
    return { batch, rows };
  });
  const cols = batch.summary.columns?.length ? batch.summary.columns : Array.from(new Set(rows.flatMap((r) => Object.keys(r.row))));
  const head = ["qualification", "probability", "band", "top_reasons", ...cols];
  const lines = [head.map(csvCell).join(",")];
  for (const r of rows) {
    const why = (r.reasons ?? []).map((x) => `${x.feature}=${x.value} (${x.effect >= 0 ? "+" : ""}${(x.effect * 100).toFixed(0)} pts)`).join("; ");
    lines.push([r.label, r.probability.toFixed(4), r.band, why, ...cols.map((c) => r.row[c])].map(csvCell).join(","));
  }
  const filename = `scored-leads-${batch.name.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || batch.id}.csv`;
  return { filename, csv: "﻿" + lines.join("\r\n") + "\r\n" };
}

export async function deleteBatch(tenantId: string, id: string) {
  await tx([tenantId], (q) => q.q(`delete from lead_batches where id = $1`, [id]));
}

// ───────────────────────── overview ─────────────────────────

export async function overview(tenantId: string): Promise<Overview> {
  await reapStale(tenantId);
  return tx([tenantId], async (q) => {
    const datasets = await q.q<Overview["datasets"][number]>(
      `select ${DS_COLS}, coalesce((profile->>'n_columns')::int, 0) n_columns, coalesce(profile->>'file', name) file,
              coalesce((profile->>'synthetic')::boolean, false) synthetic, (target_col is not null) has_target
       from lead_datasets order by created_at desc limit 50`);
    const models = await q.q<ModelLite>(
      `select m.id, m.dataset_id, d.name dataset_name, m.status, m.algo, m.target_accuracy::float target_accuracy, m.active, m.error, m.created_at, m.finished_at,
              (m.metrics->>'accuracy')::float accuracy, (m.metrics->'baseline'->>'accuracy')::float baseline,
              (m.metrics->'ci'->>'low')::float ci_low, (m.metrics->'ci'->>'high')::float ci_high, m.result->>'algo_label' algo_label, (m.metrics->'support'->>'total')::int test_rows
       from lead_models m left join lead_datasets d on d.id = m.dataset_id order by m.created_at desc limit 50`);
    const batches = await q.q<Batch>(`select id, model_id, name, source, rows, qualified, summary, created_at from lead_batches order by created_at desc limit 100`);
    return { datasets, models, activeModelId: models.find((m) => m.active)?.id ?? null, trainingModelId: models.find((m) => m.status === "training")?.id ?? null, batches };
  });
}

// ───────────────────────── optional plain-language explanation ─────────────────────────

/** A short reading of the measured numbers. Returns null when no model is available — the dashboard then simply omits it. */
export async function explainModel(tenantId: string, id: string): Promise<{ text: string; model: string; at: string } | null> {
  const m = await getModel(tenantId, id);
  if (!m.metrics || !m.result) throw bad("This model has no results to explain yet");
  const pc = (n: number | null | undefined) => (n == null ? "not available" : `${(n * 100).toFixed(1)}%`);
  const mt = m.metrics, r = m.result;
  const facts = [
    `Status: ${m.status} (target accuracy ${pc(m.target_accuracy)})`,
    `Held-out accuracy: ${pc(mt.accuracy)} (95% CI ${pc(mt.ci.low)}–${pc(mt.ci.high)}) on ${mt.support.total} leads; majority-class baseline ${pc(mt.baseline.accuracy)} (always "${mt.baseline.majority_class}")`,
    `Balanced accuracy ${pc(mt.balanced_accuracy)}, precision ${pc(mt.precision)}, recall ${pc(mt.recall)}, F1 ${pc(mt.f1)}, ROC-AUC ${mt.roc_auc?.toFixed(3) ?? "not available"}, PR-AUC ${mt.pr_auc?.toFixed(3) ?? "not available"}`,
    `Confusion matrix: TP ${mt.confusion.tp}, FP ${mt.confusion.fp}, FN ${mt.confusion.fn}, TN ${mt.confusion.tn}; errors ${r.verdict.errors}, errors allowed at target ${r.verdict.errors_allowed}`,
    `Model: ${r.algo_label}; threshold ${mt.threshold}; split: ${r.split.method} (${r.split.train_rows} train / ${r.split.test_rows} held out)`,
    `Outcome: ${r.target.n_positive} qualified, ${r.target.n_negative} not, ${r.target.n_excluded} excluded (open/blank)`,
    `Learning curve: ${r.learning_curve.verdict}; ${r.learning_curve.points.map((p) => `${p.n} rows → ${pc(p.cv_accuracy)}`).join(", ")}${r.learning_curve.ceiling ? `; estimated ceiling ${pc(r.learning_curve.ceiling.accuracy)} (estimate)` : ""}`,
    `Top columns by permutation importance (AUC drop): ${(m.features?.importance ?? []).slice(0, 6).map((i) => `${i.feature} ${i.auc_drop?.toFixed(3) ?? "n/a"}`).join(", ")}`,
    `Columns withheld as leaks: ${(m.features?.dropped ?? []).map((d) => `${d.column} (${d.rule})`).join(", ") || "none"}; force-kept: ${(m.features?.forced ?? []).join(", ") || "none"}`,
    `Diagnosis:\n${r.diagnosis.map((d) => `- ${d.title} [${d.severity}]: ${d.finding}`).join("\n")}`,
  ].join("\n");
  try {
    const res = await runLLM({
      tenantId, task: "leads_explain",
      system: "You explain a lead-classification model's test results to a marketing manager in plain British/Indian English. Use ONLY the figures supplied; quote them exactly; never invent, round up or estimate a number; if something is not supplied write 'not available'. Never say or imply the accuracy target was met unless Status is 'ready'. No filler, no headings, no bullet lists.",
      prompt: `Write 110–160 words in two short paragraphs: (1) what the model can and cannot be trusted for, starting from held-out accuracy versus the target and the majority baseline; (2) the single most useful thing to do next, grounded in the diagnosis.\n\n${facts}`,
    });
    const text = res.text.trim();
    if (!text) return null;
    const explanation = { text, model: res.model, at: new Date().toISOString() };
    await tx([tenantId], (q) => q.q(`update lead_models set explanation = $2 where id = $1`, [id, JSON.stringify(explanation)]));
    return explanation;
  } catch (e) {
    if (e instanceof LLMUnavailable) return null;
    console.error("[leads] explanation failed:", (e as Error).message);
    return null;
  }
}
