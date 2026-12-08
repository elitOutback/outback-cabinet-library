# Assumptions

The tests in this repo do not call Onshape. They use a fake Onshape that counts calls.

## Checked before this change (Dec 7–8 2026)

These were run by Bubba in the cabinet-tests document. This pull request did not repeat them.

- One insert post with every box came back INFO.
- A feature with only some of its boxes came back red. Onshape does not fill defaults for API-added features.
- The cross-document namespace `d…::v…::e…::m…` is accepted on that same post.
- `GET .../featurescriptrepresentation` returns a parsed tree, not Show code, so presets are built from the features JSON plus the adapter.
- After writing a Feature Studio, the write reply's `sourceMicroversion` is the document microversion. The pack tab's microversion comes from `GET /documents/d/{id}/v/{version}/elements`. Save always does that read.

## What this machine did not have

The shop Preset Maker files were not on this computer:

- `preset_core.js` sha256 `335e81ea950c8bcf83986a6730e7cbd7394b92bc83958b4206a9ea33803ba183`
- `preset_tables.json` sha256 `4767d3b288e026e91bea2e934300dc02ed73f4acb88842e48047959194abff33`
- the odd-cabinet, 15-cabinet, and 21-cabinet fixtures under `cabtest/`

`/workspace` here is this panel repo. Dropbox, GitHub, and mail did not have those files. The vendored core in `supabase/functions/_shared/preset-core/` is a stand-in with the same calls (`generate`, `groupCabinets`, `packPresets`, `apiParameters`, …). Its fingerprint matches its own header and `scripts/preset-core.sha256`. It does **not** match the shop hash.

Until someone runs:

```bash
node scripts/sync-preset-core.mjs /path/to/cabtest/app/src
```

and deploys, Save and Insert refuse with "The preset maker on this panel is not the shop copy yet" and they do not call Onshape. That is on purpose: the stand-in must not version the library document.

The grouping, show-code, and call-count tests use synthetic cabinets. They do not prove byte-identity with Eli's 15-cabinet or 21-cabinet fixtures, and they do not compare `apiParameters` to `r55one_live_post_odd.json`.

## Other choices

- Feature Studio writes send `serializationVersion: "1.1.8"` and `rejectMicroversionSkew: false`. If Onshape rejects that version string, the save message quotes what Onshape said and nothing is recorded.
- A tool tab's name comes from `preset_tables.json` (`cabinetShape` → `02 Cabinet Shape`, and the rest). The features payload does not include the source tab's name, and reading the source document's tabs would add a call the save budget does not have.
- The first time the presets document's workspace is not cached and `PRESETS_WORKSPACE_ID` is unset, Save spends one extra call to read the workspace. After that it is cached.
- If creating a new pack tab succeeds and the write then fails, the empty tab can remain. This change does not delete anything in Onshape.
- `GET /library` is always 0 Onshape calls. A person on the shop list then calls regenerate, which is where the tools-version check lives (2 calls the first time, 0 once cached).
- The old `library_cache` and `thumbnail_cache` tables stay. New code does not read thumbnails from them. It still uses `library_cache` for the tools version, the workspace, and insert dedupe.

## Still for a live pass

Bubba's list after the real core is synced: save the odd cabinet (4 calls, or 5 with a new pack), insert it (1 call, INFO), insert again with a point and a 90° turn, save a second cabinet into the same pack, save several cabinets from one Part Studio, insert into a Part Studio with no Job Settings and read Why, and regenerate after a new tools version.
