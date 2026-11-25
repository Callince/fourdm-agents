// The Brain — skills.
//
// A skill is a SKILL.md file: front-matter naming it, then instructions for how
// to do a particular kind of work well. They are imported from disk and stored
// in the database, so a skill survives being moved, and a packaged binary keeps
// working after the original folder is gone.
//
// Selected skills are injected into the Execute workflow as expert method — the
// Brain follows them the way a practitioner follows their own playbook.
const fs = require('fs');
const path = require('path');
const { db } = require('./db');

db.exec(`
  CREATE TABLE IF NOT EXISTS skills (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT,
    content     TEXT NOT NULL,
    source_path TEXT,
    selected    INTEGER DEFAULT 0,
    created_at  TEXT DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_name ON skills(name);
`);

// Folders worth scanning on a first run. Anything else the user points at is
// handled by importPath().
const SEED_DIRS = [
  path.join(process.env.HOME || '', 'Documents', 'SEO_PROJECTS_CLAUDECOWORKS', 'Scheduled'),
  path.join(process.env.HOME || '', 'Downloads', 'social_media_director_skills'),
  path.join(process.env.HOME || '', '.claude', 'skills')
];

// SKILL.md front matter is YAML-ish; only name and description are needed, and a
// hand-rolled reader avoids a dependency for two fields.
//
// Descriptions are routinely written as block scalars —
//   description: >
//     first line
//     second line
// — so a reader that only takes the text after the colon captures ">" and throws
// the actual description away. Indented continuation lines are folded back in.
function parseFrontMatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};

  const out = {};
  const lines = m[1].split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([a-zA-Z_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;

    const key = kv[1].toLowerCase();
    let value = kv[2].trim();

    // `>` folds the block onto one line, `|` keeps the newlines. Either way the
    // body is the indented run of lines that follows.
    if (value === '>' || value === '|' || /^[>|][-+]?$/.test(value)) {
      const folded = value.startsWith('>');
      const body = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) {
        body.push(lines[++i].trim());
      }
      value = body.join(folded ? ' ' : '\n');
    } else {
      value = value.replace(/^["']|["']$/g, '');
    }
    out[key] = value;
  }
  return out;
}

function addFromFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  if (!text.trim()) return null;

  const fm = parseFrontMatter(text);
  const name = fm.name || path.basename(path.dirname(file));
  const description = (fm.description || '').slice(0, 600);

  // Re-importing the same skill updates it rather than erroring on the unique
  // name — folders get edited, and a stale copy is worse than an overwrite.
  db.prepare(
    `INSERT INTO skills(name, description, content, source_path) VALUES(?,?,?,?)
     ON CONFLICT(name) DO UPDATE SET description=excluded.description,
       content=excluded.content, source_path=excluded.source_path`
  ).run(name, description, text, file);
  return name;
}

// Walk a directory for SKILL.md files (a skill may sit at the root or one level
// down in its own folder, which is how Claude's own skill folders are laid out).
function findSkillFiles(dir, depth = 3, acc = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isFile() && /^SKILL\.md$/i.test(e.name)) acc.push(p);
    else if (e.isDirectory() && depth > 0 && !e.name.startsWith('.') && e.name !== 'node_modules') {
      findSkillFiles(p, depth - 1, acc);
    }
  }
  return acc;
}

function importPath(dir) {
  const target = String(dir || '').trim().replace(/^~/, process.env.HOME || '~');
  if (!target) throw new Error('Give a folder path to import from.');
  if (!fs.existsSync(target)) throw new Error(`No such folder: ${target}`);

  const files = fs.statSync(target).isFile() ? [target] : findSkillFiles(target);
  if (!files.length) throw new Error(`No SKILL.md files found under ${target}`);

  const imported = files.map(addFromFile).filter(Boolean);
  return { imported, count: imported.length };
}

// Runs once on first launch so the section is not empty on arrival.
function seed() {
  if (db.prepare('SELECT COUNT(*) n FROM skills').get().n > 0) return { seeded: 0 };
  let n = 0;
  for (const d of SEED_DIRS) {
    if (!fs.existsSync(d)) continue;
    for (const f of findSkillFiles(d)) if (addFromFile(f)) n++;
  }
  return { seeded: n };
}

const list = () => db.prepare(
  'SELECT id, name, description, source_path, selected, LENGTH(content) bytes, created_at FROM skills ORDER BY name'
).all().map(r => ({ ...r, selected: !!r.selected }));

const get = id => db.prepare('SELECT * FROM skills WHERE id = ?').get(id) || null;

const setSelected = (id, on) =>
  db.prepare('UPDATE skills SET selected=? WHERE id=?').run(on ? 1 : 0, id);

const remove = id => db.prepare('DELETE FROM skills WHERE id = ?').run(id);

// Untick everything at once. With a large library, walking the list one call at a
// time to start a clean run is its own chore.
const clearSelected = () => db.prepare('UPDATE skills SET selected = 0 WHERE selected = 1').run();

const addManual = (name, content) => {
  if (!name?.trim() || !content?.trim()) throw new Error('A skill needs a name and content.');
  const fm = parseFrontMatter(content);
  db.prepare(
    `INSERT INTO skills(name, description, content, source_path) VALUES(?,?,?,?)
     ON CONFLICT(name) DO UPDATE SET description=excluded.description, content=excluded.content`
  ).run(name.trim(), (fm.description || '').slice(0, 600), content, 'pasted');
  return name.trim();
};

// The block injected into the Execute workflow. Only selected skills appear, and
// the framing matters: these are the operator's own methods, so they outrank the
// model's default approach to the task.
function promptBlock() {
  const chosen = db.prepare('SELECT name, content FROM skills WHERE selected = 1 ORDER BY name').all();
  if (!chosen.length) return '';
  return '=== YOUR METHODS ===\n' +
    'These are the operator\'s own working methods for this kind of task. They are not background ' +
    'reading — follow them. Where a method specifies a process, structure, checklist or output ' +
    'shape, use it in preference to how you would otherwise approach the work. If two methods ' +
    'conflict, say which you followed and why.\n\n' +
    chosen.map(s => `--- METHOD: ${s.name} ---\n${s.content.slice(0, 14000)}`).join('\n\n');
}

const selectedNames = () =>
  db.prepare('SELECT name FROM skills WHERE selected = 1 ORDER BY name').all().map(r => r.name);

// Every selected skill is injected into every region call, so the cost of a
// tick is not obvious from the checkbox. Reporting it lets the UI say so before
// a run rather than after the bill.
function load() {
  const r = db.prepare(
    'SELECT COUNT(*) n, COALESCE(SUM(MIN(LENGTH(content), 14000)), 0) chars FROM skills WHERE selected = 1'
  ).get();
  return { count: r.n, chars: r.chars, approxTokens: Math.round(r.chars / 4) };
}

module.exports = { seed, list, get, importPath, addManual, setSelected, remove, promptBlock, selectedNames, load, clearSelected };
