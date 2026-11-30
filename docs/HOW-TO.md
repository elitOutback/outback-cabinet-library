# How to use the cabinet panel

Open a Part Studio workspace in the job. Open the right-side panel and choose **Cabinets**. Sign in with your Onshape account the first time. Leave the panel open while you work. It sends a keep-alive so Onshape does not stop talking to it.

Versions are read-only. If the tab is a version, switch to a workspace before inserting or saving.

Anyone who signs in can browse and insert. Only people on the shop allow list can save a cabinet into the library. If you are not on that list, the Save tab explains that and does not offer the save form.

To give a teammate the panel: Company settings, then Applications, and assign that user or a team to Outback Cabinet Library. They still click Sign in once.

A read-only teammate should be shared on the library document and the tools document as Can view, and left off `save_allowlist`. They can browse and insert into their own jobs. They cannot save into the library.

## Browse

Pick a category. Categories are the Part Studio tabs in CABINET LIBRARY, such as Kitchen Base. The picker is grouped by the tab folders in CABINET LIBRARY (📁 Gooseneck, 📁 Main, ...), in the same order as the tab bar. A folder with more than one tab also has an **All in ...** choice that shows every cabinet in that folder. Tabs that are not in a folder are listed on their own. Moving a tab into a folder shows up after **Refresh library**. Each card shows the cabinet name (the **Cabinet name** on its Cabinet Shape), its type and size, whether it has doors or drawers, the room it was saved from, and a thumbnail. A cabinet is its Cabinet Shape plus every feature built on it, so drawers and obstacles drawn on their own sketches stay with their cabinet.

**Refresh library** forces a new read. You do not need it for ordinary browsing. The list is cached until the library document changes.

## Insert

Every card has a **Room** box and two buttons. A cabinet that has named mate connectors also has an **Insert by** list.

- **Insert by**: the point of the cabinet that lands on your pick. **Front center** is chosen when the cabinet has it. Other connectors you added, such as Center-Center, stay in the list. **Back left corner** is still there if you want the old point.
- **Insert**: **Parts only, into this Part Studio** posts the cabinet's features into the Part Studio you have open (one Onshape call per feature, nothing else once the panel has cached the library and job). **As its own tab** copies the library tab into the job document whole and ties it to this job's Job Settings (2 calls, whatever the size). The tab is named "Cab N - <cabinet>". Its Job Settings is a copy: if you change the job's Job Settings later, change that tab's too. Job-wide tools in the main Part Studio (CNC layout, cut lists, RazorGage, Cabinet Output) only see parts in their own Part Studio. The line under the buttons ends with the Onshape call count.
- **Build all assemblies** (under the search box): press **Check what will be built** to list the cabinets without a Cab N yet, pick a drawing template for all of them or per cabinet (Landscape Letter is the default, or No drawing), then **Build all assemblies**. It makes Cab N (box + doors/drawers mated, hinge 0 to Hinge Angle, slides 0 to Drawer Extension), its drawing, title blocks, and the Job assembly for the whole job in one go: about 3 calls per cabinet plus 1 per door or drawer, plus about 4 for the job. Cabinets already built are skipped. **Refresh job info** makes the panel re-read the job instead of using what it remembered.
- **Library document** at the top is the document the panel reads. It is remembered in this browser. The default is the company CABINET LIBRARY. Change it only when you mean to.
- **Insert at picked point**: click a corner (vertex) in the model first, then press the button. If no point is picked yet, the panel asks you to click one and waits up to a minute. The chosen point lands on that vertex.
- **Insert at origin**: no pick. The chosen point lands on the Part Studio origin.

The chosen point lands on the pick in plan (X and Y of the cabinet's sketch). The cabinet keeps the height it was saved at, the same as before: Storage Console still comes in 44 1/2" up because its sketch is offset that much.

### Named mate connectors

A named mate connector is a Mate Connector feature in the library cabinet, on a point of the cabinet's sketch. Name it for where it is, for example "Front Left Corner" or "Wall End", so the name in the list tells you which point lands on the pick. Add them in the library tab with Onshape's Mate Connector tool (pick a sketch point, owner part = the cabinet), or with the Save tab (below). The connector is copied with the cabinet, so it is in the job after an insert too.

The line above the buttons says whether a point is picked right now. The status line under them says what happened, with any warnings.

The room is optional. Leave it blank to keep the room the cabinet was saved from (shown on the card), or type the room name from this job's Job Settings.

The cabinet is tied to the point you picked: its base sketch sits on a mate connector on that vertex. Move or edit the sketch that vertex belongs to and the cabinet moves with it. The base sketch keeps its own size dimensions.

One thing does not follow on its own: a sketch drawn on a face of the cabinet (for example an obstacle outline) that has no dimension or constraint to the cabinet's edges. Onshape measures such a sketch from the origin, not from the face, so it stays put when the cabinet moves. The panel shifts these sketches to the right spot when it copies the cabinet, but if you move the cabinet later, dimension that sketch to a cabinet edge so it follows.

The new cabinet uses the Job Settings feature already in the job. If the job has none, the panel says so and the tools use their defaults.

On the test panel, **Preview (no write)** shows the feature list and warnings without writing anything, and the card shows the last message Onshape sent the panel.

## Save this cabinet

Open the job, not the library. Choose the **Save** tab. This tab is only for people on the shop allow list.

1. Load the cabinets in this Part Studio. Each cabinet is listed by its real name, for example "Storage Console [1]".
2. Choose the cabinet.
3. Uncheck any feature you do not want in the library. The Cabinet Shape and its base sketch are needed and stay checked. Unchecking a feature also unchecks the features built on it. A feature that has an error in the job is left out.
4. Under **Settings changed from the tool defaults** the panel lists only the settings this cabinet changed, grouped by tool, for example "Door / Drawer: Front type: Drawer (1 of 2)". Leave one checked to save it as it is; uncheck it to save the tool default instead.
5. Optional: under **Insert points (named mate connectors)** add extra points, such as Center-Center. Save does not keep a connector named Back left corner. It adds one connector named Front center, at the middle of the front edge, if the cabinet does not already have one. Connectors you named yourself are kept.
6. Name the cabinet and choose the library tab.
7. Click **Save this cabinet**.

The point has to be a point of the cabinet's own sketch (a corner of a part sitting right on that sketch corner also counts). Anything else is refused with a message, before anything is written.

Before saving, create a version of the document that holds the cabinet tools if you changed a Feature Studio. The library copy points at a saved version of the tools, because the library document does not contain them. If the tools changed after the newest version, the save still works and says which version it used.

The test panel can save only into a tab whose name starts with `TEST`, for example `TEST Kitchen Base`. Create that tab in the library before using the test panel to save.

## How a library tab should be built

Put one **Job Settings** feature at the top of the tab, with the rooms the saved cabinets use. Saved cabinets carry their room by name, so a room missing from the tab's Job Settings shows a "No room picked" warning in the library and the cabinet uses the job defaults there.

## Sign out

Use **Sign out** in the panel. That drops the session stored for this browser. It does not revoke the Onshape grant. To revoke the grant, use My account → Applications in Onshape.
