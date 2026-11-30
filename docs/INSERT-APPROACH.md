# How a cabinet is saved and inserted

## What a cabinet is

A cabinet is one Cabinet Shape feature plus every feature that is built on it: its face frame, mid stiles and rails, interior, doors and drawers, obstacles, custom parts, and the sketches those use. The panel works this out from the picks (queries) inside each feature, so a drawer that depends on an obstacle drawn on its own sketch stays with its cabinet. Job-wide features (Job Settings, CNC layout) are not part of any cabinet. A sketch shared by two cabinets is copied with each.

The library card name is the **Cabinet name** on the Cabinet Shape plus its number, the same "#cabLabel" Onshape shows in the feature list.

## Posting features

Onshape gives every added feature a new id, even when the request names one. So the panel posts a cabinet one feature at a time. After each post it re-points every later feature's picks at the new id, including picks stored in compressed form. Picks that also carry geometry ids (deterministic ids) have those removed, because Onshape uses the geometry ids first and they belong to the source Part Studio.

If Onshape refuses a feature part way through, the features already added in that request are suppressed and renamed "FAILED COPY - ..." (nothing is deleted) and the error names the feature that failed. An insert request only runs once, so a double click does not add two cabinets.

## Tools (Feature Studios)

Features name the Feature Studio they come from. In a job that holds its own tools (like the test document), that is a local name that only works inside that document. On **save**, the panel switches it to a saved version of that document whose tools match the job, so the library copy works in the library document. On **insert**, tools from the tools document move to its newest version; inserting into the tools document itself uses its own Feature Studios. Set `RETARGET_TOOLS=false` to keep the saved version instead. The tools document defaults to `b6e7aa5deac080bf6c6f7868`; `TOOLS_DOCUMENT_ID` overrides it.

## Placement

The base sketch of the cabinet (the one the Cabinet Shape plan uses) is put on its own mate connector:

- Floor plan sketches sit on the Top plane, with no mate connector of their own (older inserts put one at the Origin; it got in the way). Insert slides the sketch on the Top plane, or puts it on a connector only when the pick is off the floor. Save also adds one named connector, Front center, at the midpoint of the main face edge (X to the right, Z up, Y into the cabinet). A connector named Back left corner is not copied. Connectors you named are copied.
- Full assembly (Insert: Full assembly) builds Cab N - Box, one assembly per door, drawer and rollout, the Cab N assembly with revolute (0 to Hinge Angle) and slider (0 to Drawer Extension) mates, adds Cab N to the Job assembly, and makes a Cab N drawing from the Cabinet Drawings templates (Landscape Letter unless another is picked). Title 1-3, Project and Description are copied from the box composite onto Cab N so the title block fills. The box is not fixed (Onshape ignores fix on insert by API); fix it by hand if you want.
- `scripts/migrate-front-center.mjs` cleans an existing library: sketches back on the Top plane, Front center added. Dry run unless `--apply`; the live library also needs `--confirm-library`.
- On insert the chosen connector's point lands on the vertex you picked. With no choice, that connector is Front center when the cabinet has one.

Back left is read from the cabinet's main face (the first face picked on the Cabinet Shape): stand in front of that face; back is away from it and left is your left. Without a main face the panel uses the lowest X and highest Y of the sketch. Height offsets and rotation on a base sketch's own mate connector are kept.

Sketches drawn on a face of the cabinet are measured from the origin by Onshape, so the panel shifts them by the same amount the cabinet moved (two small FeatureScript reads per copy). Sketches on Front or Right planes cannot sit on a mate connector without changing their plane, so they are moved to the picked point but are not tied to it; the reply says so.

## Room

The room plate pick only works in the Part Studio it was made in. Save stores the room name instead. Insert uses the room typed in the panel, or keeps the saved name when the box is blank.

## Overrides

The Save tab reads each tool's parameter list (featurespecs, cached by tool version) and lists only choices and switches that differ from the tool default and are visible with the cabinet's other settings. Unchecked ones are set back to the default in the library copy. Sizes and other numbers are always saved as they are.

## Full assembly

Parts only stops after the feature posts.

Full assembly then does the steps in `assemblyPlan`: parts, metadata, elements, an assembly tab for the box, each door, drawer, and rollout, the Cab N assembly, and the Job assembly when that tab is missing, then one instance post per placement, one assembly-definition read (repeated if the instances are not there yet), one mate per Hinge, Slide, or Center pair, one drawing create, and one sheet edit to ANSI A (landscape letter). One door, an existing Job tab, and a template is 15 calls on top of the parts insert.

A warm Parts only insert that places by a connector is 1 library check + 1 connector measure + 1 job read + 1 post per feature, and 1 more if the tools version is not cached. Eight features is 11 calls.

Tab folders are not created. The public documents API has no create-folder call. Tabs are named `Cab N - Box`, `Cab N - Door n`, `Cab N - Drawer n`, `Cab N - Rollout n`, `Cab N`, and `Cab N - Drawing`.

The drawing request sends the template fields and the new assembly id together. Onshape's drawings guide shows those as two separate examples. That combination was not called from this environment.

The library document id is a panel setting (remembered in the browser) sent on library, insert, and save. The server still falls back to `LIBRARY_DOCUMENT_ID` or `ffb2d7d79c6f1acfbfdcffac` when the setting is empty.
