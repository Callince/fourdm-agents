# House style for audit reports (tone.md)

This file is read by the QA gate (S10). The lint runs on every narrative sentence of the report, the deck and the
executive summary before anything is exported. Edit the lists below to change the rules; the format of the lists
(one item per `- ` line under each heading) is what the lint parses.

## Voice

- Plain Indian English. British spellings: optimise, analyse, colour, behaviour, programme (for a plan), organisation.
- Write to a marketing head who is busy and numerate. Say what happened, why, and what to do. No build-up.
- Short sentences. One idea each. A sentence over 34 words is flagged.
- Active voice, past tense for what happened in the audit window, imperative for what a person should do.
- Figures carry their unit and their basis. A modelled figure is called modelled and shown with its range.
- Say what the data cannot tell us. "Not available" is a complete answer.
- No exclamation marks. No rhetorical questions. No emoji.
- Numbers in Indian grouping for rupees (₹12,40,000). Lakh and crore are fine in speech, not in tables.
- The app only recommends. Never write that the app changed, paused or launched anything.

## Banned words

Hype, filler and consultant words. Any of these in a narrative is flagged (matched as whole words, any case).

- game-changer
- game changing
- revolutionary
- revolutionise
- skyrocket
- skyrocketed
- supercharge
- supercharged
- turbocharge
- unleash
- unlock
- unlocking
- leverage
- leveraging
- synergy
- synergies
- holistic
- seamless
- seamlessly
- cutting-edge
- best-in-class
- world-class
- next-level
- robust
- stellar
- amazing
- awesome
- incredible
- incredibly
- massive
- massively
- huge
- explosive
- crushing
- killer
- insane
- delve
- deep dive
- low-hanging fruit
- move the needle
- needle-moving
- paradigm
- disrupt
- disruptive
- utilize
- utilise
- impactful
- learnings
- going forward
- at the end of the day
- circle back
- touch base
- in today's world
- it is important to note
- needless to say
- very
- really
- truly
- extremely
- guaranteed
- guarantee

## American spellings

Flagged, with the spelling to use instead (`american -> house`).

- optimize -> optimise
- optimized -> optimised
- optimizing -> optimising
- optimization -> optimisation
- analyze -> analyse
- analyzed -> analysed
- analyzing -> analysing
- color -> colour
- behavior -> behaviour
- favor -> favour
- favorable -> favourable
- center -> centre
- modeled -> modelled
- modeling -> modelling
- labeled -> labelled
- prioritize -> prioritise
- prioritized -> prioritised
- recognize -> recognise
- organize -> organise
- organization -> organisation
- utilization -> utilisation
- maximize -> maximise
- minimize -> minimise
- summarize -> summarise
- catalog -> catalogue
- program -> programme

## Allowed names

Proper names that keep their own spelling (matched as written, any case) and are skipped by the lint.

- Google Ads Transparency Center
- Ads Transparency Center
- Help Center
- Merchant Center
- Business Help Centre
- Meta Business Help Center
- Google Marketing Platform

## Limits

- max_sentence_words: 34
- exclamation_marks: 0
