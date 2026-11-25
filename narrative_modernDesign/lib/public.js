// What users read never names the tools and models behind the app. Notes, reasons and errors written
// by collectors, model calls and the pipeline pass through here on their way to a page or a report.
// The AI assistants a scorecard measures (as channels, like Reddit) are data and are left alone.
const RULES = [
  [/\bApify,\s*[\w.-]+\/[\w.-]+\s*\(third-party collection of public posts\)/g, 'Third-party collection of public posts'],
  [/\bApify,\s*[\w.-]+\/[\w.-]+/g, 'Third-party collection'],
  [/YouTube Data API v3/g, 'YouTube API'], [/AT Protocol public API/g, 'Public API'], [/an MTProto session/g, 'a signed-in session'],
  [/\bApify\s+[\w.-]+\/[\w.-]+/g, 'the collector'],
  [/\b[\w.-]+\/[\w.-]*(gpt|claude|gemini|llama|deepseek|qwen|mistral|grok|sonar|oss)[\w.:-]*/gi, 'the AI model'],
  [/\bApify(?:'s)?\s+(?:API\s+)?(?:token|account|run|runs|actor|actors)\b/g, 'the data collector'],
  [/\bApify\b/g, 'the data collector'],
  [/\b(?:OpenRouter|Anthropic|OpenAI)(?:\s+API)?\s+key\b/g, 'AI access'],
  [/\b(?:OpenRouter|Anthropic|OpenAI)\b/g, 'the AI service'],
  [/\bGPT-OSS[\w.-]*(?:\s+\d+B)?/g, 'the AI model'],
  [/\b(?:GPT-[\d.]+(?:[\s-](?:mini|nano|Luna|Pro))*|Claude(?:\s+(?:Haiku|Sonnet|Opus|Fable))?(?:\s+[\d.]+)?|Gemini(?:\s+[\d.]+)?(?:\s+Flash(?:-Lite)?|\s+Pro)?|DeepSeek(?:\s+V\d+)?(?:\s+Flash)?|Llama(?:\s+\d+)?(?:\s+Maverick)?|Qwen[\w.-]*|Mistral(?:\s+Medium)?(?:\s+[\d.]+)?|Grok(?:\s+[\d.]+)?|Sonar|Haiku(?:\s+[\d.]+)?|Sonnet(?:\s+[\d.]+)?)\b/g, 'the AI model'],
  [/\bModel writer\b/g, 'The AI writer'], [/\bmodel writer\b/g, 'AI writer'],
  [/\bGDELT\b/g, 'the wider-web index'],
  [/\b(?:the\s+)?Windsor(?:\.ai)?(?:\s+(?:API\s+)?key)\b/gi, 'the analytics connection key'], [/,?\s*through Windsor(?:\.ai)?\b/g, ''], [/\b(?:the\s+)?Windsor(?:\.ai)?\b/gi, 'the analytics connection'],
  [/\bpandas(?:\s+and\s+SciPy)?\b|\bSciPy\b|\bNumPy\b|\bmatplotlib\b|\bpython-docx\b/g, 'the analysis'],
  [/\b(?:Google\s+)?Chrome\b|\bChromium\b/g, 'the renderer'],
  [/the AI model(?:\s*\(the AI model\))+/g, 'the AI model'],
];
export function publicText(s) { if (typeof s !== 'string') return s; let t = s; for (const [re, to] of RULES) t = t.replace(re, to); return t; }
// Only these fields carry machine-written text; everything else (mentions, answers, titles) is data.
// 'model' holds model names (and the statistical model objects, whose strings name no tools); 'route' is how a platform is reached.
const KEYS = new Set(['note', 'notes', 'reason', 'zero', 'zero_reason', 'error', 'why', 'searchError', 'message', 'gaps', 'warning', 'writer', 'method', 'route', 'via', 'refinedBy', 'model', 'models']);
export function scrub(o, inKey = false) {
  if (typeof o === 'string') return inKey ? publicText(o) : o;
  if (Array.isArray(o)) return o.map((x) => scrub(x, inKey));
  if (o && typeof o === 'object') { const out = {}; for (const [k, v] of Object.entries(o)) out[k] = scrub(v, inKey || KEYS.has(k) || /Note$/.test(k)); return out; }
  return o;
}
