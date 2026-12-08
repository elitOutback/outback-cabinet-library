# How a cabinet is inserted

A preset is one custom feature. The panel posts that feature once. Onshape builds the cabinet from it. There is no per-feature copy, no job read, and no namespace map on insert.

Checked live on 7 Dec 2026, in the cabinet-tests document, scratch tab only: one `POST /partstudios/.../features` with all 47 parameters of the odd-cabinet preset came back INFO and built 20 parts. Sending only some of the boxes left the feature red, because Onshape does not fill dialog defaults for a feature added by the API. The rule is: send every box. The manifest is the list of boxes.

The feature's namespace is `d<document>::v<version>::e<tab>::m<microversion>` of the pack tab at the version Save published. Enum boxes carry that same namespace.

A picked point is a query list with `deterministicIds`, not a query string. No point means an empty query list. The preset then uses the spot it was saved with and says so in its notes. Turn sets `planAngle` to `90 deg`. Mirror sets `planMirror`. Own sizes set `sizePrefix` to `cab<n>_`. The room box is left empty unless someone types one; the preset finds the room by name.

INFO is a normal result. The preset writes its notes that way. WARNING means the cabinet is in and Why will explain. ERROR means it went in red.

Why is a separate featurescript eval (`getFeatureStatus` plus the preset's notes variable). It is one call, and only if someone presses it.

## Save

One save of any number of cabinets from the same Part Studio:

1. Read the Part Studio features, including which ones are red. Red ones are left out. No second status call.
2. Group the cabinets (each Cabinet Shape, plus the features that pick it). Job Settings and Room are not copied. Sketches are drawn into each preset that uses them.
3. Build the preset code. A note that starts with PROBLEM stops the save. Nothing is written. A NOT COPIED note is a warning and does not stop the save.
4. Write one pack Feature Studio. At most 5 presets share a tab. A full pack opens another tab (one extra call) and the version is still one.
5. Version the presets document.
6. Read that version's tabs. The write reply's microversion is the document microversion, not the pack tab's, so this read is always done.

That is 4 calls when a pack has room and the tools list is already cached. A cold tools cache adds the tools version list and that version's tabs (up to 2) and then those are cached.

If the version or the tabs read fails, the rows are marked needs-version. Publish does the version and the tabs read (2 calls).

## Pictures

The card picture is an SVG drawn from the sketch entities saved with the preset. The panel does not call `/thumbnails`.

## What was removed

The old insert copied features one at a time, retargeted tools, and could build assemblies from those copies. That path is gone, including Build all assemblies, because it only worked on cabinets inserted the old way. Cabinets that have no preset are not inserted. Eli rebuilds the ones he still wants.
