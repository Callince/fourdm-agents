/**
 * Segment rule builder over `visitor_features` (alias `vf`).
 *
 * A definition is a tree of groups and rules. compileRules() turns it into a WHERE fragment
 * plus positional parameters. Values are NEVER concatenated into SQL: the only text that
 * reaches the SQL string comes from the whitelist below (column expressions and operators);
 * every user-supplied value — including the affinity key in "affinity.<key>" — is a $n param.
 *
 * Pure module (no server-only import) so the UI can share the types, fields and operators.
 */

export type FieldType = "number" | "enum" | "text" | "boolean";
export type Op = "=" | "!=" | ">" | ">=" | "<" | "<=" | "in" | "not_in" | "contains" | "is_true" | "is_false";
export type Rule = { field: string; op: Op; value?: unknown };
export type RuleGroup = { combinator: "and" | "or"; rules: (Rule | RuleGroup)[] };

export type RuleField = {
  key: string;
  label: string;
  type: FieldType;
  group: "Engagement" | "Funnel & value" | "Content" | "Context" | "Consent";
  /** SQL expression over alias vf (whitelisted, never user text). */
  expr: string;
  unit?: string;
  help?: string;
  /** enums: fixed options (otherwise distinct values come from /api/audience/fields). */
  options?: string[];
  /** "affinity": the user picks a topic/product key; the field is written "affinity.<key>". */
  dynamicKey?: boolean;
};

export const OPS_BY_TYPE: Record<FieldType, Op[]> = {
  number: ["=", "!=", ">", ">=", "<", "<=", "in", "not_in"],
  enum: ["=", "!=", "in", "not_in", "contains"],
  text: ["=", "!=", "in", "not_in", "contains"],
  boolean: ["is_true", "is_false"],
};

export const OP_LABELS: Record<Op, string> = {
  "=": "is",
  "!=": "is not",
  ">": ">",
  ">=": "≥",
  "<": "<",
  "<=": "≤",
  in: "is any of",
  not_in: "is none of",
  contains: "contains",
  is_true: "is true",
  is_false: "is false",
};

export const FUNNEL_STAGES = ["aware", "engaged", "considering", "intent", "converted"];
export const RFM_SEGMENTS = ["Champions", "Loyal researchers", "Promising newcomers", "Needs attention", "At risk", "Hibernating"];

export const RULE_FIELDS: RuleField[] = [
  { key: "engagement_score", label: "Engagement score", type: "number", group: "Engagement", expr: "vf.engagement_score", unit: "0–100", help: "Composite of depth, time, scroll, videos, downloads and high-intent actions" },
  { key: "sessions", label: "Sessions", type: "number", group: "Engagement", expr: "vf.sessions" },
  { key: "page_views", label: "Page views", type: "number", group: "Engagement", expr: "vf.page_views" },
  { key: "total_time_s", label: "Time on site", type: "number", group: "Engagement", expr: "vf.total_time_s", unit: "seconds" },
  { key: "recency_days", label: "Days since last visit", type: "number", group: "Engagement", expr: "vf.recency_days", unit: "days" },
  { key: "video_completes", label: "Videos completed", type: "number", group: "Engagement", expr: "vf.video_completes" },
  { key: "funnel_stage", label: "Funnel stage", type: "enum", group: "Funnel & value", expr: "vf.funnel_stage", options: FUNNEL_STAGES },
  { key: "rfm_segment", label: "RFM segment", type: "enum", group: "Funnel & value", expr: "vf.rfm_segment", options: RFM_SEGMENTS },
  { key: "converted", label: "Converted (submitted a form)", type: "boolean", group: "Funnel & value", expr: "vf.converted" },
  { key: "high_intent_actions", label: "High-intent actions", type: "number", group: "Funnel & value", expr: "vf.high_intent_actions", help: "Price calculator, dealer locator, WhatsApp, form starts" },
  { key: "comparisons", label: "Comparisons", type: "number", group: "Funnel & value", expr: "vf.comparisons" },
  { key: "downloads", label: "Downloads", type: "number", group: "Funnel & value", expr: "vf.downloads" },
  { key: "top_affinity", label: "Top content affinity", type: "enum", group: "Content", expr: "vf.top_affinity" },
  { key: "affinity", label: "Affinity views of…", type: "number", group: "Content", expr: "", dynamicKey: true, help: "Views of one topic or product, e.g. affinity.range ≥ 2" },
  { key: "geo_region", label: "Region", type: "enum", group: "Context", expr: "vf.geo_region" },
  { key: "geo_city", label: "City", type: "enum", group: "Context", expr: "vf.geo_city" },
  { key: "primary_device", label: "Primary device", type: "enum", group: "Context", expr: "vf.primary_device" },
  { key: "first_source", label: "First source", type: "enum", group: "Context", expr: "vf.first_source" },
  { key: "first_campaign", label: "First campaign", type: "enum", group: "Context", expr: "vf.first_campaign" },
  { key: "has_marketing_consent", label: "Marketing consent", type: "boolean", group: "Consent", expr: "vf.has_marketing_consent" },
];

const BY_KEY = new Map(RULE_FIELDS.map((f) => [f.key, f]));
const MAX_RULES = 100;
const MAX_DEPTH = 6;
const MAX_LIST = 500;

export class RuleError extends Error {
  constructor(message: string, public path: string) {
    super(message);
  }
}

export function isGroup(x: Rule | RuleGroup): x is RuleGroup {
  return !!x && typeof x === "object" && "rules" in x && Array.isArray((x as RuleGroup).rules);
}

/** Resolve "affinity.range" / "sessions" to a field definition + (for affinity) its key. */
export function resolveField(field: string): { def: RuleField; affinityKey?: string } {
  if (typeof field !== "string" || !field) throw new RuleError("Rule is missing a field", "field");
  if (field.startsWith("affinity.")) {
    const key = field.slice("affinity.".length);
    if (!key || key.length > 80) throw new RuleError(`Affinity key must be 1–80 characters (got "${field}")`, "field");
    return { def: BY_KEY.get("affinity")!, affinityKey: key };
  }
  const def = BY_KEY.get(field);
  if (!def || def.dynamicKey) {
    throw new RuleError(`Unknown field "${field}". Allowed: ${RULE_FIELDS.map((f) => (f.dynamicKey ? "affinity.<topic>" : f.key)).join(", ")}`, "field");
  }
  return { def };
}

function num(v: unknown, path: string): number {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new RuleError(`Expected a number, got ${JSON.stringify(v)}`, path);
  return n;
}
function str(v: unknown, path: string): string {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") throw new RuleError(`Expected text, got ${JSON.stringify(v)}`, path);
  if (v.length > 200) throw new RuleError("Value is too long (max 200 characters)", path);
  return v;
}
function list(v: unknown, path: string): unknown[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : null;
  if (!arr || !arr.length) throw new RuleError("Pick at least one value", path);
  if (arr.length > MAX_LIST) throw new RuleError(`At most ${MAX_LIST} values`, path);
  return arr;
}

/**
 * Compile a rule tree into a parameterized WHERE fragment over alias `vf`.
 * `offset` = number of params already used by the caller (first placeholder is $offset+1).
 */
export function compileRules(def: RuleGroup, offset = 0): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  let count = 0;
  const p = (v: unknown) => {
    params.push(v);
    return `$${offset + params.length}`;
  };

  const rule = (r: Rule, path: string): string => {
    if (!r || typeof r !== "object") throw new RuleError("Rule must be an object", path);
    if (++count > MAX_RULES) throw new RuleError(`Too many rules (max ${MAX_RULES})`, path);
    const { def: f, affinityKey } = resolveField(r.field);
    const op = r.op;
    if (!OPS_BY_TYPE[f.type].includes(op)) {
      throw new RuleError(`Operator "${String(op)}" isn't valid for ${f.label} (${f.type}). Use one of: ${OPS_BY_TYPE[f.type].join(", ")}`, `${path}.op`);
    }
    const expr = affinityKey !== undefined ? `coalesce((vf.affinity ->> ${p(affinityKey)})::float8, 0)` : f.expr;
    const vp = `${path}.value`;

    if (f.type === "boolean") return op === "is_true" ? `(${expr} is true)` : `(${expr} is not true)`;

    if (f.type === "number") {
      if (op === "in" || op === "not_in") {
        const arr = list(r.value, vp).map((x, i) => num(x, `${vp}[${i}]`));
        const sql = `${expr} = any(${p(arr)}::float8[])`;
        return op === "in" ? `(${sql})` : `(not coalesce(${sql}, false))`;
      }
      const n = num(r.value, vp);
      if (op === "!=") return `(${expr} is distinct from ${p(n)}::float8)`;
      return `(${expr} ${op} ${p(n)}::float8)`;
    }

    // enum / text
    if (op === "in" || op === "not_in") {
      const arr = list(r.value, vp).map((x, i) => str(x, `${vp}[${i}]`));
      const sql = `${expr} = any(${p(arr)}::text[])`;
      return op === "in" ? `(coalesce(${sql}, false))` : `(not coalesce(${sql}, false))`;
    }
    if (op === "contains") {
      const s = str(r.value, vp);
      if (!s) throw new RuleError("Enter some text to search for", vp);
      return `(${expr} ilike ${p(`%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`)})`;
    }
    const s = str(r.value, vp);
    if (op === "!=") return `(${expr} is distinct from ${p(s)}::text)`;
    return `(${expr} = ${p(s)}::text)`;
  };

  const group = (g: RuleGroup, path: string, depth: number): string => {
    if (!g || typeof g !== "object" || !Array.isArray(g.rules)) throw new RuleError("Group must have a rules array", path);
    if (depth > MAX_DEPTH) throw new RuleError(`Groups nest too deep (max ${MAX_DEPTH})`, path);
    if (g.combinator !== "and" && g.combinator !== "or") throw new RuleError(`Combinator must be "and" or "or" (got ${JSON.stringify(g.combinator)})`, path);
    const parts = g.rules.map((r, i) => (isGroup(r) ? group(r, `${path}.rules[${i}]`, depth + 1) : rule(r, `${path}.rules[${i}]`)));
    if (!parts.length) return "true";
    return parts.length === 1 ? parts[0] : `(${parts.join(g.combinator === "and" ? " and " : " or ")})`;
  };

  return { where: group(def, "definition", 1), params };
}

/** Human-readable one-liner of a definition ("Funnel stage is intent and (City is Bengaluru or …)"). */
export function describeRules(def: RuleGroup): string {
  const val = (v: unknown) => (Array.isArray(v) ? v.join(", ") : String(v ?? ""));
  const one = (r: Rule | RuleGroup): string => {
    if (isGroup(r)) return r.rules.length ? `(${r.rules.map(one).join(` ${r.combinator} `)})` : "(everyone)";
    const field = r.field?.startsWith("affinity.") ? `views of ${r.field.slice(9)}` : (BY_KEY.get(r.field)?.label ?? r.field);
    if (r.op === "is_true" || r.op === "is_false") return `${field} ${OP_LABELS[r.op]}`;
    return `${field} ${OP_LABELS[r.op] ?? r.op} ${val(r.value)}`;
  };
  const s = def.rules.length ? def.rules.map(one).join(` ${def.combinator} `) : "Everyone";
  return s.length > 300 ? s.slice(0, 297) + "…" : s;
}
