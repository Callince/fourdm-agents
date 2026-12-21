"use client";

import { useEffect, useState } from "react";

// DigitalWorkFactory: copy this app's agencies, users and brands into the one Brand Record, and decide the
// brand pairs that look like the same client. Agency admins only; the API refuses anyone else.
type Side = { id: string; name: string; domain: string | null; apps: string[] };
type Pair = { a: Side; b: Side; reason: string };
type Brand = { id: string; name: string; domain: string | null; isDemo: boolean; links: { app: string; name: string }[] };
type Result = { app: string; agencies: number; users: number; brands: number; brandsCreated: number; brandsLinkedToExisting: number; pairs: Pair[] };

const API = "/api/admin/brand-record";

export default function BrandRecordPage() {
  const [pairs, setPairs] = useState<Pair[] | null>(null);
  const [brands, setBrands] = useState<Brand[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [keys, setKeys] = useState<{ brand: string; kind: string; hint: string | null; sourceApp: string }[] | null>(null);
  const [vaultMsg, setVaultMsg] = useState("");
  const vault = async (method: "GET" | "POST") => {
    const r = await fetch("/api/admin/vault", { method });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setVaultMsg(j?.error?.message ?? "The shared vault could not be reached"); return null; }
    return j;
  };
  const loadKeys = async () => { const d = await vault("GET"); if (d) setKeys(d.keys ?? []); };
  const copyKeys = async () => {
    const d = await vault("POST");
    if (d) {
      setVaultMsg(`Copied from ${d.app}: ${d.found} stored keys found — ${d.copied} copied and read back, ${d.unchanged} already there, ${d.keptNewer} left because another app holds a newer one, ${d.noBrand} for brands not in the record yet, ${d.unreadable} this app could not read.`);
      await loadKeys();
    }
  };
  type Spend = { budget: { month: string; limitInr: number; spentInr: number; share: number; level: "ok" | "warn" | "stopped"; calls: number; estimatedInr: number; known: boolean }; limitSetBy: string | null; byApp: { app: string; inr: number; calls: number }[]; byBrand: { brand: string; inr: number; calls: number }[]; byModel: { model: string; inr: number; calls: number }[] };
  const [spend, setSpend] = useState<Spend | null>(null);
  const [limit, setLimit] = useState("");
  const [spendMsg, setSpendMsg] = useState("");
  const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
  const spendCall = async (method: "GET" | "PUT", payload?: unknown) => {
    const r = await fetch("/api/admin/model-spend", { method, headers: payload ? { "content-type": "application/json" } : undefined, body: payload ? JSON.stringify(payload) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setSpendMsg(j?.error?.message ?? "Model spending could not be read"); return; }
    setSpend(j); setLimit(String(Math.round(j.budget.limitInr))); setSpendMsg(method === "PUT" ? "Limit saved." : "");
  };
  const saveLimit = () => { const n = Number(limit.replace(/[,\s₹]/g, "")); if (Number.isFinite(n) && n >= 0) void spendCall("PUT", { monthlyInr: n }); else setSpendMsg("Enter the limit as a number of rupees."); };
  const [evidence, setEvidence] = useState<{ total: number; byBrand: { brand: string; app: string; numbers: number; observed: number; notObserved: number; withRange: number; newest: string | null }[] } | null>(null);
  const [evidenceMsg, setEvidenceMsg] = useState("");
  const loadEvidence = async () => {
    const r = await fetch("/api/admin/evidence");
    const j = await r.json().catch(() => ({}));
    if (!r.ok) setEvidenceMsg(j?.error?.message ?? "The evidence register could not be read"); else setEvidence(j);
  };
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function call(method: "GET" | "POST" | "PATCH" | "PUT", payload?: unknown) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(API, { method, headers: payload ? { "content-type": "application/json" } : undefined, body: payload ? JSON.stringify(payload) : undefined });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message ?? data?.message ?? `The request failed (${res.status})`);
      return data;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }
  const refresh = async () => { const d = await call("GET"); if (d) { setPairs(d.pairs ?? []); setBrands(d.brands ?? []); setNames({}); } };
  useEffect(() => { void refresh(); void loadKeys(); void spendCall("GET"); void loadEvidence(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = async () => { const d = await call("POST"); if (d) { setResult(d); await refresh(); } };
  const rename = async (b: Brand) => { const name = (names[b.id] ?? "").trim(); if (name && name !== b.name && (await call("PUT", { brandId: b.id, name }))) await refresh(); };
  const decide = async (keep: Side, other: Side, decision: "merge" | "separate") => { if (await call("PATCH", { a: keep.id, b: other.id, decision })) await refresh(); };
  const label = (s: Side) => `${s.name}${s.domain ? ` (${s.domain})` : ""} — in ${s.apps.join(", ") || "no app"}`;
  const btn = { padding: "8px 14px", borderRadius: 8, border: "1px solid currentColor", background: "transparent", color: "inherit", cursor: "pointer", font: "inherit" } as const;

  return (
    <main style={{ maxWidth: 760, margin: "48px auto", padding: "0 20px", lineHeight: 1.5 }}>
      <h1 style={{ fontSize: 24, fontWeight: 600 }}>Brand Record</h1>
      <p>Copy this app&apos;s agencies, people and brands into the one shared record. It is safe to run again: it only adds and updates.</p>
      <p><button style={btn} disabled={busy} onClick={copy}>{busy ? "Working…" : "Copy this app's accounts"}</button></p>
      {error && <p role="alert" style={{ color: "#b42318" }}>{error}</p>}
      {result && (
        <p>Copied from {result.app}: {result.agencies} agencies, {result.users} people, {result.brands} brands — {result.brandsCreated} new in the record, {result.brandsLinkedToExisting} linked to a brand already there.</p>
      )}
      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32 }}>Brands that may be the same client</h2>
      {pairs === null ? <p>Loading…</p> : pairs.length === 0 ? <p>Nothing is waiting for a decision.</p> : (
        <ul style={{ listStyle: "none", padding: 0 }}>
          {pairs.map((p) => (
            <li key={p.a.id + p.b.id} style={{ border: "1px solid rgba(128,128,128,.4)", borderRadius: 10, padding: 14, marginBottom: 12 }}>
              <div>{label(p.a)}</div>
              <div>{label(p.b)}</div>
              <div style={{ opacity: 0.7, fontSize: 13 }}>{p.reason}</div>
              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                <button style={btn} disabled={busy} onClick={() => decide(p.a, p.b, "merge")}>Merge into one brand</button>
                <button style={btn} disabled={busy} onClick={() => decide(p.a, p.b, "separate")}>Keep apart</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32 }}>Brands in the record</h2>
      <p style={{ opacity: 0.7, fontSize: 13 }}>Renaming changes the name in the shared record only. Each app keeps its own name for the brand.</p>
      {brands === null ? <p>Loading…</p> : brands.length === 0 ? <p>No brands yet. Copy this app&apos;s accounts first.</p> : (
        <ul style={{ listStyle: "none", padding: 0 }}>
          {brands.map((b) => (
            <li key={b.id} style={{ border: "1px solid rgba(128,128,128,.4)", borderRadius: 10, padding: 14, marginBottom: 12 }}>
              <div style={{ fontWeight: 600 }}>{b.name}{b.isDemo ? " (demo)" : ""}</div>
              <div style={{ opacity: 0.7, fontSize: 13 }}>{b.domain ?? "no website"} — {b.links.map((l) => `${l.app}: ${l.name}`).join("; ") || "not linked to any app"}</div>
              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                <input aria-label={`New name for ${b.name}`} value={names[b.id] ?? b.name} onChange={(e) => setNames({ ...names, [b.id]: e.target.value })}
                  style={{ flex: "1 1 240px", padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(128,128,128,.6)", background: "transparent", color: "inherit", font: "inherit" }} />
                <button style={btn} disabled={busy || !(names[b.id] ?? "").trim() || (names[b.id] ?? b.name).trim() === b.name} onClick={() => rename(b)}>Rename</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32 }}>Stored keys in the shared vault</h2>
      <p style={{ opacity: 0.7, fontSize: 13 }}>Copies the keys stored in this app (API keys and connection details) into the one shared vault, filed by brand. This app keeps its own copies. Only the last four characters are ever shown.</p>
      <button style={btn} onClick={copyKeys}>Copy this app&apos;s stored keys</button>
      {vaultMsg && <p style={{ marginTop: 12 }}>{vaultMsg}</p>}
      {keys === null ? <p>Loading…</p> : keys.length === 0 ? <p style={{ marginTop: 12 }}>The shared vault holds no keys for this agency yet.</p> : (
        <table style={{ width: "100%", marginTop: 12, borderCollapse: "collapse", fontSize: 14 }}>
          <thead><tr>{["Brand", "Key", "Ends in", "Copied from"].map((h) => <th key={h} style={{ textAlign: "left", padding: "6px 8px", borderBottom: "1px solid rgba(128,128,128,.4)" }}>{h}</th>)}</tr></thead>
          <tbody>{keys.map((k) => (
            <tr key={`${k.brand}|${k.kind}`}>{[k.brand, k.kind, k.hint ?? "", k.sourceApp].map((v, i) => <td key={i} style={{ padding: "6px 8px", borderBottom: "1px solid rgba(128,128,128,.2)" }}>{v}</td>)}</tr>
          ))}</tbody>
        </table>
      )}
      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32 }}>Model spending</h2>
      <p style={{ opacity: 0.7, fontSize: 13 }}>One monthly limit, in rupees, for model calls from every app together. The apps warn at 80% and pause model calls at 100% until the limit is raised or the month ends; data pulls and everything that does not use a model keep working.</p>
      {spendMsg && <p role="status">{spendMsg}</p>}
      {spend === null ? <p>Loading…</p> : !spend.budget.known ? <p role="alert" style={{ color: "#b42318" }}>The factory database cannot be reached, so spending is not being counted and model calls are not limited.</p> : (
        <>
          <p style={{ fontWeight: 600, color: spend.budget.level === "stopped" ? "#b42318" : spend.budget.level === "warn" ? "#b54708" : "inherit" }}>
            {spend.budget.month}: {rupees(spend.budget.spentInr)} of {rupees(spend.budget.limitInr)} used ({Math.round(spend.budget.share * 100)}%), {spend.budget.calls} calls
            {spend.budget.level === "stopped" ? " — model calls are paused" : spend.budget.level === "warn" ? " — close to the limit" : ""}
          </p>
          {spend.budget.estimatedInr > 0 && <p style={{ opacity: 0.7, fontSize: 13 }}>{rupees(spend.budget.estimatedInr)} of this is estimated from token counts, because the provider reported no cost.</p>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <label htmlFor="model-limit">Monthly limit (₹)</label>
            <input id="model-limit" inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)}
              style={{ flex: "0 1 160px", padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(128,128,128,.6)", background: "transparent", color: "inherit", font: "inherit" }} />
            <button style={btn} onClick={saveLimit}>Save limit</button>
            <span style={{ opacity: 0.7, fontSize: 13 }}>{spend.limitSetBy ? `set by ${spend.limitSetBy}` : "the starting limit"}</span>
          </div>
          {([["By app", spend.byApp.map((r) => [r.app, r.inr, r.calls] as const)], ["By brand (this agency)", spend.byBrand.map((r) => [r.brand, r.inr, r.calls] as const)], ["By model", spend.byModel.map((r) => [r.model, r.inr, r.calls] as const)]] as const).map(([title, rows]) => rows.length > 0 && (
            <table key={title} style={{ width: "100%", marginTop: 12, borderCollapse: "collapse", fontSize: 14 }}>
              <thead><tr>{[title, "Spent", "Calls"].map((h, i) => <th key={h} style={{ textAlign: i ? "right" : "left", padding: "6px 8px", borderBottom: "1px solid rgba(128,128,128,.4)" }}>{h}</th>)}</tr></thead>
              <tbody>{rows.map(([k, v, c]) => (
                <tr key={k}><td style={{ padding: "6px 8px", borderBottom: "1px solid rgba(128,128,128,.2)" }}>{k}</td><td style={{ padding: "6px 8px", textAlign: "right", borderBottom: "1px solid rgba(128,128,128,.2)" }}>{rupees(v)}</td><td style={{ padding: "6px 8px", textAlign: "right", borderBottom: "1px solid rgba(128,128,128,.2)" }}>{c}</td></tr>
              ))}</tbody>
            </table>
          ))}
        </>
      )}
      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32 }}>Evidence register</h2>
      <p style={{ opacity: 0.7, fontSize: 13 }}>Every number an app reports is written here once, by code, with its basis, range, source and date. Numbers that are not observed are estimated, modelled or assumed.</p>
      {evidenceMsg && <p role="alert" style={{ color: "#b42318" }}>{evidenceMsg}</p>}
      {evidence === null ? (evidenceMsg ? null : <p>Loading…</p>) : evidence.byBrand.length === 0 ? <p>No numbers are registered for this agency&apos;s brands yet. They appear as the apps run.</p> : (
        <table style={{ width: "100%", marginTop: 12, borderCollapse: "collapse", fontSize: 14 }}>
          <thead><tr>{["Brand", "App", "Numbers", "Observed", "Not observed", "With a range", "Last written"].map((h, i) => <th key={h} style={{ textAlign: i > 1 && i < 6 ? "right" : "left", padding: "6px 8px", borderBottom: "1px solid rgba(128,128,128,.4)" }}>{h}</th>)}</tr></thead>
          <tbody>{evidence.byBrand.map((r) => (
            <tr key={`${r.brand}|${r.app}`}>{[r.brand, r.app, r.numbers, r.observed, r.notObserved, r.withRange, r.newest ?? ""].map((v, i) => <td key={i} style={{ textAlign: i > 1 && i < 6 ? "right" : "left", padding: "6px 8px", borderBottom: "1px solid rgba(128,128,128,.2)" }}>{v}</td>)}</tr>
          ))}</tbody>
        </table>
      )}
    </main>
  );
}
