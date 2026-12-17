# Assumptions

The tests in this repo do not call Onshape. They use a fake Onshape that counts calls.

## Checked before this change (Dec 7–8 2026)

These were run by Bubba in the cabinet-tests document. This pull request did not repeat them.

- One insert post with every box came back INFO.
- A feature with only some of its boxes came back red. Onshape does not fill defaults for API-added features.
- The cross-document namespace `d…::v…::e…::m…` is accepted on that same post.
- `GET .../featurescriptrepresentation` returns a parsed tree, not Show code, so presets are built from the features JSON plus the adapter.
- After writing a Feature Studio, the write reply's `sourceMicroversion` is the document microversion. The pack tab's microversion comes from `GET /documents/d/{id}/v/{version}/elements`. Save always does that read.

## The shop generator

`preset_core.js` (`6a8ec220e11517c2d2fc1b46738ac2ce03b9e17fa93e20c95ab2b03324f3ff61`) and `preset_tables.json` (`68412a5a9e628091914dd0a80f1a3748afe581a89558ed2e3e0eba441acd560f`) are vendored with `scripts/sync-preset-core.mjs`. The fingerprint test checks both hashes. A later copy that does not match those hashes makes Save and Insert refuse before any Onshape call.

`scripts/json_to_showcode.py` is the reference converter. The panel adapter matches it on the 15-cabinet features JSON. `test/fixtures/presets/` holds that JSON, the old grouping file, the 21-cabinet merged Show code, and the plain-feature Show code. The 21-cabinet test checks that each cabinet's preset from the whole Part Studio equals the preset of that cabinet alone. Of the 15 reference cabinets, 13 match that grouping file feature for feature. Storage Console and the next cabinet also take sketch `FX4sWObroM8fu1e_1`, which the older grouping left out and the new grouper draws for both.

## Other choices

- Round 57: the core knows each cabinet tool's dialog (`dialog`, `dialogItems`, `shownWhen`, `shownWhenItems` in `preset_tables.json`, built by `make_dialog_tables.py` from the Feature Studios). Boxes the tool sets itself (ALWAYS_HIDDEN, read-outs) are never listed or made adjustable and stay as saved. An input switched on by a value that was changed is listed even at its default (Mid Stile / Rail: Place = From bottom lists the 12 in opening size). The plain values inside a locked list (More mid stiles / rails members) are rows of their own (`itemRows`) that can be kept, left out, or made adjustable; their boxes are named `<prefix>_<list>_<item number>_<key>`. A list with outside picks (list with picks) no longer shows the tool's hidden item boxes. Box labels for the cabinet tools use the dialog's own wording.
- Round 56: the converter writes the solved place of arcs, circles and sketch points (not only lines), and one `// preset-sketch-ties [...]` comment per sketch with the constraints that tie an arc or circle (its radius, what its center is dimensioned to). The core reads it for the size plan: an arc keeps its ends on the sizes and its bulge (or bends to its own fixed radius), a hole keeps its size and its distance from the line it is dimensioned to. No other sketch constraint is written.
- Round 56 (live finding): Onshape's Show code declares a sketch's solver starting positions (`const initialGuess... = {...};`) right after the sketch's `{ constraints }` block. The core copies that declaration into the sketch once and now also removes the original, so a pasted kept sketch no longer declares it twice (Onshape: "Variable initialGuess... already declared in this scope"). The panel's own converter never writes these lines, so panel presets are unchanged.
- Round 56: `preset_tables.json` carries Onshape's own defaults for plain features (extrude, fillet, chamfer, transform, mirror, move face, shell, draft, boolean, patterns and more, read from the std library) and the conditions under which each dialog value is shown. They only change which values the page lists as changed; the panel's generated code for plain features is unchanged.
- Feature Studio writes send `serializationVersion: "1.1.8"` and `rejectMicroversionSkew: false`. If Onshape rejects that version string, the save message quotes what Onshape said and nothing is recorded.
- Tool imports are pinned with `toolImports` to the current tools version. The tab is the studio id in `preset_tables.json` when that id is in the tools document, otherwise the tab whose name matches the studio (`cabinet case`, and the rest). A missing tab stops the save after the features read.
- The first time the presets document's workspace is not cached and `PRESETS_WORKSPACE_ID` is unset, Save spends one extra call to read the workspace. After that it is cached.
- If creating a new pack tab succeeds and the write then fails, the empty tab can remain. This change does not delete anything in Onshape.
- `GET /library` is always 0 Onshape calls. A person on the shop list then calls regenerate, which is where the tools-version check lives (2 calls the first time, 0 once cached).
- The old `library_cache` and `thumbnail_cache` tables stay. New code does not read thumbnails from them. It still uses `library_cache` for the tools version, the workspace, and insert dedupe.

## Still for a live pass

Bubba's live pass, still not run from this machine: save the odd cabinet (4 calls, or 5 with a new pack), insert it (1 call, INFO), insert again with a point and a 90° turn, save a second cabinet into the same pack, save several cabinets from one Part Studio, insert into a Part Studio with no Job Settings and read Why, and regenerate after a new tools version.

## Round 78 (Dec 17 2026): tool boxes, update prompt, rebuild, previous version

- Storage Console went red at Cabinet Shape: the Dec 15 tools added "Switch face" (cjSwitchFace) to Angle butt rows of Mitered corner overrides, and the Dec 10 tables did not know it, so the preset did not send it. The tables are rebuilt from the Dec 15 Feature Studio sources (offline). Boxes the saved featurespecs did not have get their defaults from the source (source_defaults.py in the Preset Maker).
- Every preset write fills any box a tool declares and the cabinet did not set, at the tool's default (tool-boxes.mjs): list items through the core's item filling, top-level boxes in each tool call. The box list is per tools version: the library cache, else preset_tables.json when it was built from that tools version (boxesToolsVersions), else GET featurespecs once per tab (then cached).
- Opening the panel no longer updates presets. It asks (regenerate check, no write) and shows "Tools are newer – update presets?".
- Rebuild presets = regenerate with force (also when the tools version matches). A rebuilt preset is not packed twice next to its old copy.
- Before a preset is rewritten, what it pointed at is kept in source_ref.previous; an insert that is not red keeps source_ref.lastGood. Use previous version swaps back (database only). No new column, no migration.
