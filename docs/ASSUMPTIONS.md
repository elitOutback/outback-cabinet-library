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

`preset_core.js` (`58a496d2cb941159c2d5db9ce6de8414a4d8ea42b6aff2f1600fc1110b9782bc`) and `preset_tables.json` (`61cf5f3d43de3a52fbfc00229311f5777e7592d39f71a4c14dc8671cd781aa33`) are vendored with `scripts/sync-preset-core.mjs`. The fingerprint test checks both hashes. A later copy that does not match those hashes makes Save and Insert refuse before any Onshape call.

`scripts/json_to_showcode.py` is the reference converter. The panel adapter matches it on the 15-cabinet features JSON. `test/fixtures/presets/` holds that JSON, the old grouping file, the 21-cabinet merged Show code, and the plain-feature Show code. The 21-cabinet test checks that each cabinet's preset from the whole Part Studio equals the preset of that cabinet alone. Of the 15 reference cabinets, 13 match that grouping file feature for feature. Storage Console and the next cabinet also take sketch `FX4sWObroM8fu1e_1`, which the older grouping left out and the new grouper draws for both.

## Other choices

- Feature Studio writes send `serializationVersion: "1.1.8"` and `rejectMicroversionSkew: false`. If Onshape rejects that version string, the save message quotes what Onshape said and nothing is recorded.
- Tool imports are pinned with `toolImports` to the current tools version. The tab is the studio id in `preset_tables.json` when that id is in the tools document, otherwise the tab whose name matches the studio (`cabinet case`, and the rest). A missing tab stops the save after the features read.
- The first time the presets document's workspace is not cached and `PRESETS_WORKSPACE_ID` is unset, Save spends one extra call to read the workspace. After that it is cached.
- If creating a new pack tab succeeds and the write then fails, the empty tab can remain. This change does not delete anything in Onshape.
- `GET /library` is always 0 Onshape calls. A person on the shop list then calls regenerate, which is where the tools-version check lives (2 calls the first time, 0 once cached).
- The old `library_cache` and `thumbnail_cache` tables stay. New code does not read thumbnails from them. It still uses `library_cache` for the tools version, the workspace, and insert dedupe.

## Still for a live pass

Bubba's live pass, still not run from this machine: save the odd cabinet (4 calls, or 5 with a new pack), insert it (1 call, INFO), insert again with a point and a 90° turn, save a second cabinet into the same pack, save several cabinets from one Part Studio, insert into a Part Studio with no Job Settings and read Why, and regenerate after a new tools version.
