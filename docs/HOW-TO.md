# How to use the cabinet panel

Open a Part Studio workspace in the job. Open the right-side panel and choose **Cabinets**. Sign in with your Onshape account the first time. Leave the panel open while you work. It sends a keep-alive so Onshape does not stop talking to it.

Versions are read-only. If the tab is a version, switch to a workspace before inserting or saving.

Anyone who signs in can browse and insert. Only people on the shop allow list can save a cabinet into the library. If you are not on that list, the Save tab explains that and does not offer the save form.

## Browse

Pick a category. Categories are the Part Studio tabs in CABINET LIBRARY, such as Kitchen Base. Each card shows the cabinet name, a size read from the base sketch, and a thumbnail. If the thumbnail is labeled "category thumbnail", Onshape did not return a part image for that cabinet, so the card shows the whole tab.

**Refresh library** forces a new read. You do not need it for ordinary browsing. The list is cached until the library document changes.

## Insert

1. Click **Insert** on the cabinet.
2. Type the room, or tap one of the suggestions. Suggestions are only shortcuts. The room you type is what is stored.
3. Click **Pick back-left point, then insert**.
4. In the model, click the vertex where the back-left corner of the base should land.

The new cabinet uses the Job Settings feature already in the job. It does not use the settings stored on the library tab. The base sketch keeps its size and angle dimensions. It is not fixed in place, so you can drag the sketch and edit those dimensions and the cabinet follows.

Name the back-left corner of each library base sketch **Back left**. That is the point that lands on the vertex you pick.

On the test panel, **Preview insert** shows the warnings without writing features.

## Save this cabinet

Open the job, not the library. Choose the **Save** tab. This tab is only for people on the shop allow list.

1. Load the cabinets in this Part Studio.
2. Choose the cabinet.
3. Uncheck any feature you do not want in the library. The base sketch stays checked.
4. Uncheck a style or type if the library copy should use the feature's own default instead of the value from this job. Leave it checked to save the value you see.
5. Name the cabinet and choose the library tab.
6. Click **Save this cabinet**.

The test panel can save only into a tab whose name starts with `TEST`, for example `TEST Kitchen Base`. Create that tab in the library before using the test panel to save.

## How a library tab should be built

Put one **01 Job Settings** feature on the tab. Build each cabinet on its own base sketch, with that cabinet's features directly under the sketch. If a cabinet needs another sketch that is not a new cabinet, start that sketch's name with `+`.

After you change a Feature Studio, create a version of the tools document. Insert copies cabinets onto that version. Until a version exists, an insert keeps the tool version the cabinet was saved with.

## Sign out

Use **Sign out** in the panel. That drops the session stored for this browser. It does not revoke the Onshape grant. To revoke the grant, use My account → Applications in Onshape.
