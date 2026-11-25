Aesthetic+ — build this design
==============================

What it does
------------
A live link between Aesthetic+ and Figma. While this plugin's window is open in
Figma, pressing "Push to Figma" in Aesthetic+ builds the design into the open
file automatically:
  - a page per website page, a 1440 desktop and a 390 phone frame on each
  - every section as an auto-layout frame, with the licensed photographs the
    website uses placed as image fills (credits kept on each layer)
  - text and colour styles, colour variables, the button as a component set
  - ON_CLICK reactions, so the pages are clickable in presentation mode
Progress streams back into Aesthetic+, which shows links to every built page.

Pushing the same study again REPLACES the pages from its previous push and
updates the existing styles and variables instead of duplicating them. Only
pages this plugin made for that study are ever removed.

Installing it (once)
--------------------
1. In Aesthetic+: Design Visualiser → Figma card → "Download the plugin".
   That copy is already paired with your Aesthetic+ (it carries the
   connection code), so there is nothing to type.
2. Figma desktop app → Menu → Plugins → Development → Import plugin from manifest…
3. Choose manifest.json from the unzipped folder.

Using it
--------
1. Open the Figma file you want the design in (or a new one).
2. Plugins → Development → Aesthetic+ — build this design. Leave it open.
3. In Aesthetic+ press "Push to Figma". Done — every later push builds by itself.
   You can also start a build from the study list inside the plugin.

Why a plugin
------------
Figma lets no outside application write into a file: the REST API cannot
create layers, the desktop MCP server is read-only, and the remote MCP server
only admits Figma's allow-listed clients. A plugin is the route Figma provides.

Security
--------
The plugin talks only to Aesthetic+ on this machine. Every request carries the
connection code; "Make a new code" in Aesthetic+ disconnects every plugin
paired with the old one.

If a typeface is missing
------------------------
Inter is substituted and the plugin says which family. Install the real one and
the text styles pick it up.
