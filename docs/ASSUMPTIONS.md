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

`preset_core.js` (`458d51acd1f251246e87025deb09b40df41d41fc04acfbf89d946a24c420cd4e`) and `preset_tables.json` (`d2c36c77330a2013d48d330e2933b464b50dcc1530d164ab1b21ab00590e04ff`) are vendored with `scripts/sync-preset-core.mjs`. The fingerprint test checks both hashes. A later copy that does not match those hashes makes Save and Insert refuse before any Onshape call.

`scripts/json_to_showcode.py` is the reference converter. The panel adapter matches it on the 15-cabinet features JSON. `test/fixtures/presets/` holds that JSON, the old grouping file, the 21-cabinet merged Show code, and the plain-feature Show code. The 21-cabinet test checks that each cabinet's preset from the whole Part Studio equals the preset of that cabinet alone. Of the 15 reference cabinets, 13 match that grouping file feature for feature. Storage Console and the next cabinet also take sketch `FX4sWObroM8fu1e_1`, which the older grouping left out and the new grouper draws for both.

## Other choices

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
