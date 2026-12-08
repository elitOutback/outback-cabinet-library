# How to use the cabinet panel

Open a Part Studio workspace in the job. Open the right-side panel and choose **Cabinets**. Sign in with your Onshape account the first time. Leave the panel open while you work.

Versions are read-only. If the tab is a version, switch to a workspace before inserting or saving.

Anyone who signs in can browse and insert. Only people on the shop allow list can save a preset, publish one, or update presets when the cabinet tools change.

## Browse

The list is the presets that have been saved. It does not call Onshape. Folders and categories are the ones chosen at save time. Each card shows the name, the size, a picture drawn from the saved sketch, and a status:

- **Ready** — it can be inserted.
- **Needs publish** — the code is saved but the version did not finish. Press **Publish**.
- **Older tools** — a newer tools version exists. The old preset still inserts. Someone on the shop list presses **Update presets**.
- **Problem** — the preset maker refused this cabinet. The card says why.

**Refresh** reloads the list. It still does not call Onshape.

## Insert

On the card:

- **Pick point** — the spot the cabinet sits on. Leave it blank to use the spot it was saved with.
- **Pick plane** — only if you want a different plane.
- **Turn 90°**, **Mirror**, **Own sizes** — optional.
- **Room** — leave it blank. The preset finds the room by name in this Part Studio's Job Settings. The hint lists the rooms it was saved with.
- **Insert** — one Onshape call. The line under the button ends with how many calls that was.
- **Why?** — shows after a warning or a red cabinet. That is one more call.

A normal insert says the cabinet is in. A warning says to press Why. Red says the cabinet went in red: press Why, or delete it.

The Part Studio needs a Job Settings feature. If it does not, the cabinet goes in red and Why names Job Settings.

## Save

Open the job, not the library. Choose **Save**. This tab is only for people on the shop list.

1. **Load cabinets.** The panel reads this Part Studio once and lists each cabinet, for example "Cab 1 — Storage Console (14 features)". Warnings under a cabinet are things it will not copy, or a sketch it shares.
2. Tick the cabinets you want. Several at once is fine. They still cost one save.
3. Type the shop name, the category, and the folder (Trailer / Main).
4. **Save.**

A Part Studio can hold many cabinets. You do not need one tab per cabinet.

If the tools document has no tab with the same name as one of this cabinet's tools, nothing is written.

If Onshape accepts the code but the version does not finish, the card says **Needs publish**. Press **Publish**.

## Update presets

When the cabinet tools get a new version, a person on the shop list opens the panel (or presses **Update presets**). The presets are rebuilt from what was saved. The jobs that already have a cabinet do not change. A preset that cannot be rebuilt stays on the old tools and the panel says so.

## Sign out

**Sign out** drops the session in this browser. It does not revoke the Onshape grant. To revoke that, use My account → Applications in Onshape.
