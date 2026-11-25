# Project Brain

This folder is the "brain and memory" Claude Cowork uses for this project.

## Folder map
- **00_Context/** — Claude reads these first, every task. Edit them anytime.
  - `aboutme.md` — who you are + standing preferences (source of truth).
  - `context.md` — what you're working on now + background (update often).
  - `tone.md` — voice and writing rules.
  - `tools.md` — which connectors/skills to use for which jobs.
  - `memory.md` — running log Claude reads AND appends to.
- **01_Projects/** — raw materials / inputs, one subfolder per task.
- **02_Outputs/** — finished deliverables, organized by task.
- **03_Templates/** — examples of good output for Claude to imitate.
- **_INSTRUCTIONS.md** — paste its contents into the Cowork project's Instructions field.

## Setup (one time)
1. Open this folder as a Cowork project (or connect it as your project folder).
2. Open `_INSTRUCTIONS.md`, copy the block, paste it into the project's **Instructions** field.
3. Fill in the `[bracketed]` placeholders in the 00_Context files — start with aboutme + context.

## Keeping it sharp
- Keep the 00_Context files small so Claude reads them in full each session.
- Let only `memory.md` grow; prune it occasionally.
- If anything contradicts `aboutme.md`, that file wins for identity/preferences.
