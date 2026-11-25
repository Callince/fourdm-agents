// Shapes shared by the leads server module, its API routes and the /leads page (type-only on the client).

export type ValueRole = "positive" | "negative" | "open";

export type ProfileColumn = {
  name: string;
  type: "numeric" | "categorical" | "datetime" | "text" | "id" | "pii" | "empty" | "constant";
  pii: "email" | "phone" | "name" | null;
  missing_pct: number | null;
  cardinality: number;
  examples: string[];
  stats?: { min: number; median: number; max: number; mean: number };
  top?: { value: string; count: number }[];
  range?: { from: string; to: string };
};

export type TargetCandidate = {
  column: string;
  score: number;
  candidate: boolean;
  values: { value: string; count: number; share: number; suggest: ValueRole; guess: boolean }[];
  positive: string[];
  negative: string[];
  open: string[];
  missing: number;
};

export type LeadProfile = {
  rows: number;
  n_columns: number;
  columns: ProfileColumn[];
  targets: TargetCandidate[];
  duplicates: Record<string, number>;
  date_range: { column: string; from: string; to: string; days: number } | null;
  type_counts: Record<string, number>;
  source: { kind: string; used: string; header_row: number | null; candidates?: { label: string; rows: number; columns: number; used: boolean }[]; [k: string]: unknown };
  warnings: string[];
  file: string;
  synthetic?: boolean;
};

export type Dataset = {
  id: string;
  name: string;
  rows: number;
  target_col: string | null;
  value_roles: Record<string, ValueRole>;
  status: string;
  created_at: string;
  campaign_id: string | null;
  profile: LeadProfile;
};

export type TrainConfig = {
  target: string;
  roles: Record<string, ValueRole>;
  targetAccuracy: number;
  forceKeep: string[];
  exclude: string[];
};

export type Confusion = { tn: number; fp: number; fn: number; tp: number };

export type Metrics = {
  accuracy: number;
  balanced_accuracy: number | null;
  precision: number | null;
  recall: number | null;
  specificity: number | null;
  f1: number | null;
  roc_auc: number | null;
  pr_auc: number | null;
  brier: number;
  confusion: Confusion;
  support: { positive: number; negative: number; total: number };
  baseline: { majority_class: string; accuracy: number; note: string };
  lift_over_baseline: number;
  ci: { low: number; high: number; level: number; method: string };
  errors: number;
  threshold: number;
  cv_accuracy_at_threshold: number;
  calibration: string;
  threshold_objective: string;
  threshold_note: string;
  curves: {
    roc: { fpr: number; tpr: number }[];
    pr: { recall: number; precision: number }[];
    calibration: { bin: string; predicted: number; observed: number; n: number }[];
  };
};

export type Candidate = {
  name: string; label: string; stage: "default" | "tuned" | "ensemble"; params: Record<string, unknown>; selected: boolean;
  cv_accuracy: number; cv_accuracy_std: number; cv_balanced_accuracy: number; cv_f1: number; cv_roc_auc: number; fit_seconds: number;
};

export type GuardRow = {
  column: string; action: "kept" | "dropped" | "forced"; rule: string | null; reason: string | null; type: string; warning?: boolean;
  evidence: { fill_positive?: number | null; fill_negative?: number | null; single_auc?: number | null; single_accuracy?: number | null };
};

export type Importance = { feature: string; type: string; derived: string[]; accuracy_drop: number; accuracy_drop_std: number; auc_drop: number | null };

export type Features = { used: string[]; n_features: number; report: GuardRow[]; importance: Importance[]; dropped: GuardRow[]; forced: string[]; importance_method: string };

export type Diagnosis = { factor: string; title: string; severity: "high" | "medium" | "low" | "info"; finding: string; action: string };

export type TrainResult = {
  verdict: { met: boolean; headline: string; detail: string; errors: number; errors_allowed: number; gap_points: number; ci_below_target: boolean };
  split: { method: "time" | "stratified_random"; reason: string; date_column: string | null; train_rows: number; test_rows: number; test_size: number;
    train_range?: { from: string; to: string } | null; test_range?: { from: string; to: string } | null; train_positive_rate: number; test_positive_rate: number };
  target: { column: string; values: { value: string; count: number; role: string }[]; positive_values: string[]; negative_values: string[];
    excluded_values: { value: string; count: number; role: string }[]; n_positive: number; n_negative: number; n_excluded: number; n_total: number; positive_rate: number; negative_rule: string };
  learning_curve: { points: { n: number; train_accuracy: number; cv_accuracy: number; cv_std: number }[]; verdict: string; last_gain: number | null;
    ceiling: { accuracy: number; basis: string; method: string } | null };
  diagnosis: Diagnosis[];
  bands: { cuts: { hot: number; cold: number }; stats: { band: string; share: number; qualified_rate: number | null; n: number }[] };
  data: { rows_in_file: number; duplicates_removed: number; rows_labelled: number; rows_excluded: number; train_rows: number; test_rows: number };
  selection: { cv_folds: number; threshold: number; threshold_curve: { threshold: number; score: number }[]; note: string };
  algo_label: string;
  seconds: number;
  versions: Record<string, string>;
};

export type Progress = { step: number; total: number; label: string; log: string[]; startedAt: string };

export type Model = {
  id: string;
  dataset_id: string | null;
  dataset_name: string | null;
  status: "training" | "ready" | "below_target" | "error";
  algo: string | null;
  target_accuracy: number;
  active: boolean;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  config: Partial<TrainConfig>;
  progress: Partial<Progress>;
  metrics: Metrics | null;
  features: Features | null;
  candidates: Candidate[] | null;
  result: TrainResult | null;
  explanation: { text: string; model: string; at: string } | null;
};

export type ModelLite = Pick<Model, "id" | "dataset_id" | "dataset_name" | "status" | "algo" | "target_accuracy" | "active" | "error" | "created_at" | "finished_at"> & {
  accuracy: number | null; baseline: number | null; ci_low: number | null; ci_high: number | null; algo_label: string | null; test_rows: number | null;
};

export type Reason = { feature: string; value: string; effect: number; direction: "up" | "down" };

export type Batch = {
  id: string; model_id: string; name: string; source: string; rows: number; qualified: number; created_at: string;
  summary: { bands?: Record<string, number>; mean_probability?: number; threshold?: number; warnings?: string[]; missing_columns?: string[]; unseen?: Record<string, { rows: number; examples: string[] }>;
    reason_method?: string; model?: { algo_label?: string; status?: string; holdout?: { accuracy: number; baseline: number; n: number } }; pii?: Record<string, string>; columns?: string[] };
};

export type ScoredRow = { row_no: number; row: Record<string, unknown>; label: string; band: string; probability: number; reasons: Reason[] };

export type Overview = {
  datasets: (Omit<Dataset, "profile"> & { n_columns: number; file: string; synthetic: boolean; has_target: boolean })[];
  models: ModelLite[];
  activeModelId: string | null;
  trainingModelId: string | null;
  batches: Batch[];
};
