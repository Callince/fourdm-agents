// Handing the folder to Claude.
//
// The engineered build runs the development through the API: it works, it is
// checked, and it costs eight dollars and thirteen minutes during which the
// interface can only say "working". That is the wrong shape for this job.
//
// This is the right shape. The built site is written out as a real folder — the
// unzipped equivalent of the zip the user would otherwise download — with a
// CLAUDE.md that briefs whoever opens it, and then Claude is opened on that
// folder. The development happens in a session the user can see, steer and
// interrupt, which is what they would do with the zip anyway.
//
// Nothing here is clever. It writes files and asks macOS to open an
// application, and if that fails it hands back the command so the user can run
// it themselves.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/* The brief the session opens with. It is written into the folder rather than
   passed as an argument so it survives: whoever opens this folder in a month
   gets the same instructions. */
function claudeMd(doc, spec, qa) {
  const b = (spec && spec.components && spec.components.button) || {};
  const sys = (spec && spec.system) || {};
  const errs = ((qa || {}).issues || []).filter(i => i.level === 'error');
  const warns = ((qa || {}).issues || []).filter(i => i.level === 'warn');

  return `# ${doc.brand.name} — website

This folder is a **design concept built to a specification**. Everything in it
was chosen by the client in Aesthetic+ and must survive into the finished site.

Open \`index.html\` — no server, no build step, no dependency.

## What you are being asked to do

Develop this into the production front end. Work the way you would with any
handover: read the specification, open the pages, resize the window, and fix
what is wrong. **Do not redesign it.**

## What is fixed, and what is yours

**Fixed — these came from the client and are not yours to change:**

${(spec && spec.chosen || []).map(c => `- **${c.aspect}** — ${c.ref} ${c.name}${c.oneLiner ? `: ${c.oneLiner}` : ''}`).join('\n')}

- Every value in \`_docs/BUILD-SPECIFICATION.html\`. Read it first. If you think
  a value is wrong, implement it anyway and say so.
- The copy. It is the brand's own words, taken from their site.
- The photography in \`img/\` and its credits. It is licensed for commercial use
  and modification; **for CC BY and CC BY-SA the attribution is a condition of
  use, not a courtesy.** See \`_docs/PHOTOGRAPHY-CREDITS.txt\`.

**Yours — how any of that is expressed:**

- The structure of the stylesheets, the cascade layers, the custom properties.
- The markup, as long as it keeps the class names the specification's markup
  contracts name.
- The responsive behaviour. Make it intrinsic rather than breakpoint-driven
  wherever a layout allows it.
- The script. There is very little of it and there should stay very little.

## The system, at a glance

${(sys.type && sys.type.families || []).map(f => `- **${f.role}**: ${f.family}${(f.weights || []).length ? ` (${f.weights.join(', ')})` : ''}`).join('\n')}
${(sys.colour && sys.colour.roles || []).map(r => `- \`--ap-${r.token}\`: ${r.value}${r.use ? ` — ${r.use}` : ''}`).join('\n')}
${sys.space ? `- Container ${sys.space.container}px, gutter ${sys.space.gutter}px, ${sys.space.base}px spacing grid, ${sys.space.measure}ch measure` : ''}
${b.anatomy ? `- Primary action: ${b.anatomy.height}px tall, ${b.anatomy.radius}px radius, ${b.anatomy.padX}px padding-inline, ${b.anatomy.tap}px minimum target` : ''}

## How this build was checked

Every page was opened in Chrome at **390, 768 and 1440px** and audited in the
page: horizontal overflow, computed contrast against the real backdrop, tap
target sizes, image alt text and intrinsic dimensions, heading order, duplicate
ids, landmarks, form labels, link names, the 12px type floor and the 35–85
character reading measure.

${qa ? ((qa.clean || (!errs.length && !warns.length))
    ? '**It passes every check.** Do not regress it.'
    : `**${errs.length} error(s) and ${warns.length} warning(s) are outstanding. Fix them first:**\n\n${
      [...errs, ...warns].slice(0, 20).map(i => `- \`${i.rule}\` ${i.detail}${i.where ? ` — ${i.where}` : ''} (at ${(i.widths || []).join('/')}px)`).join('\n')}`)
  : 'No quality report was produced for this build.'}

${(qa && qa.fidelity) ? (qa.fidelity.faithful
    ? `**Fidelity: ${qa.fidelity.matched} of ${qa.fidelity.checked} specified values were read back out of the rendered page and every one matched.** Keep it that way — \`_docs/build-specification.json\` carries the selector and property each value governs, so this is re-checkable.`
    : `**Fidelity: ${qa.fidelity.diverged} value(s) do not match the specification.** Fix these:\n\n${(qa.fidelity.divergences || []).slice(0, 12).map(d => `- \`${d.selector} { ${d.property} }\` should be \`${d.want}\`, renders \`${d.got}\``).join('\n')}`)
  : ''}

## Before it ships

- The photography is licensed and credited but it is a **stand-in** chosen to
  show the composition. Commission or licence the real thing and replace the
  files in \`img/\` — they are named \`<page>-<section>.jpg\`, so nothing else has
  to change.
- Copy marked **"New copy needed"** has to be written.
${(doc.pages || []).filter(p => p.status === 'new').length
    ? `- ${doc.pages.filter(p => p.status === 'new').length} of these pages do not exist on the live site yet: ${doc.pages.filter(p => p.status === 'new').map(p => p.name).join(', ')}.`
    : ''}

## In \`_docs\`

| | |
|---|---|
| \`BUILD-SPECIFICATION.html\` | every value, where it came from, and the markup contract for every section pattern. **Read this first.** |
| \`build-specification.json\` | the same thing, machine-readable, with the selector and property each value governs |
| \`QUALITY-REPORT.txt\` | what the browser found, at which widths |
| \`PHOTOGRAPHY-CREDITS.txt\` | every image, its author and its licence |
| \`FIGMA-MAKE-PROMPT.txt\` | the same design written as a prompt |
`;
}

/* The first thing to say in the session. Short, because the detail is in
   CLAUDE.md and repeating it wastes the window. */
function openingPrompt(doc) {
  return `Read CLAUDE.md, then _docs/BUILD-SPECIFICATION.html. `
    + `This is the ${doc.counts.pages}-page ${doc.brand.category || 'website'} concept for ${doc.brand.name}. `
    + `Develop it into the production front end: keep every value, every word of copy and every image credit exactly as specified, `
    + `fix anything the quality report flags, and make it responsive from 320px to 2560px with nothing breaking in between. `
    + `Open the pages and check your work rather than assuming it.`;
}

/* Ask macOS to open the folder in Claude.
 *
 * The desktop app first, because that is what "open Claude" means to someone
 * looking at a button. If it is not there, the command to run in a terminal is
 * handed back instead — a button that silently does nothing is worse than a
 * line of text that works. */
function open(folder, { app = 'Claude' } = {}) {
  return new Promise(resolve => {
    const hasApp = fs.existsSync(`/Applications/${app}.app`);
    if (!hasApp) return resolve({ opened: false, why: `${app}.app is not in /Applications` });
    execFile('/usr/bin/open', ['-a', app, folder], { timeout: 20000 }, (err, _out, stderr) => {
      if (err) return resolve({ opened: false, why: (stderr || err.message || '').trim().slice(0, 200) });
      resolve({ opened: true, app });
    });
  });
}

const cliFor = folder => `cd ${JSON.stringify(folder)} && claude`;

module.exports = { claudeMd, openingPrompt, open, cliFor };
