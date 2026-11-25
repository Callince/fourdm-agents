"""One-off: replace runLLM … parseJson in src/server/llm.ts with the retry-ladder version."""
import pathlib

root = pathlib.Path(__file__).resolve().parent.parent
p = root / "src/server/llm.ts"
s = p.read_text()
seg = (root / "scripts/_llm_segment.txt").read_text()
a = s.index("export async function runLLM(opts: {")
b = s.index("// ── OpenRouter catalog")
assert "class Skip" not in s, "already patched"
s = s[:a] + seg + s[b:]
old = "  ms: number;\n  fallback?: boolean;\n};"
assert old in s
s = s.replace(old, "  ms: number;\n  fallback?: boolean;\n  /** How many attempts the call took (1 = first try). */\n  attempts?: number;\n  /** The reply needed cleaning, or was cut off and closed at its last complete item. */\n  repaired?: boolean;\n};")
old = " * the caller gets LLMUnavailable and must produce its code-computed (\"rules\") document.\n */"
assert old in s
s = s.replace(old, " * the caller gets LLMUnavailable and must produce its code-computed (\"rules\") document.\n *\n * Failure rule: one bad reply never fails a step. Every call climbs a ladder — the task's model, the\n * same model again with twice the output room, then a model from the other lab — and a reply is read\n * with readJson(), which recovers JSON wrapped in prose, with raw line breaks, or cut off mid-way.\n */")
p.write_text(s)
print("patched", len(s))
