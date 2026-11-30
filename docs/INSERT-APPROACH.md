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

- In the library the connector sits on the origin and the sketch is moved so the cabinet's back left corner is at the connector.
- On insert the connector sits on the vertex you picked, so the cabinet follows that vertex.

Back left is read from the cabinet's main face (the first face picked on the Cabinet Shape): stand in front of that face; back is away from it and left is your left. Without a main face the panel uses the lowest X and highest Y of the sketch. Height offsets and rotation on a base sketch's own mate connector are kept.

Sketches drawn on a face of the cabinet are measured from the origin by Onshape, so the panel shifts them by the same amount the cabinet moved (two small FeatureScript reads per copy). Sketches on Front or Right planes cannot sit on a mate connector without changing their plane, so they are moved to the picked point but are not tied to it; the reply says so.

## Room

The room plate pick only works in the Part Studio it was made in. Save stores the room name instead. Insert uses the room typed in the panel, or keeps the saved name when the box is blank.

## Overrides

The Save tab reads each tool's parameter list (featurespecs, cached by tool version) and lists only choices and switches that differ from the tool default and are visible with the cabinet's other settings. Unchecked ones are set back to the default in the library copy. Sizes and other numbers are always saved as they are.
