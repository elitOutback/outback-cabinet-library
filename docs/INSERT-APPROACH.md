# How a cabinet is inserted

The panel copies features. It does not insert a derived Part Studio.

## Options that were considered

**Copy each feature with `addPartStudioFeature`.** `GET /api/partstudios/.../features` returns the feature list. `POST` to the same path with this body adds one feature:

```json
{ "btType": "BTFeatureDefinitionCall-1406", "feature": { } }
```

That body is the one in the [features guide](https://onshape-public.github.io/docs/api-adv/featureaccess/). A body that sends `features` (plural) does not add the feature ([forum 26720](https://forum.onshape.com/discussion/26720/how-to-use-the-api-to-execute-a-featurescript-to-create-a-custom-feature)). An Onshape employee described this as the way to add a custom feature: post the feature JSON, and keep the `namespace` that points at the Feature Studio ([forum 18560](https://forum.onshape.com/discussion/18560/how-do-i-add-a-custom-feature-i-wrote-in-featurescript-to-my-partstudio-using-the-api)).

This is the path the panel uses. The copied cabinet is a normal feature list. The user can edit the base sketch and the cabinet features rebuild. The cost is one POST per feature. No batch-add endpoint is documented.

**Derived Part Studio.** A derive feature references another studio as a unit. It does not give the job an editable copy of Eli's cabinet features, and it does not swap the library Job Settings feature for the job's Job Settings feature. That fails the two requirements that the cabinet stay editable and follow the job's settings.

**Duplicate the document or the tab.** That copies every cabinet on the tab and still leaves library Job Settings in the copy.

**Assembly insert.** These cabinets are Part Studio features, not assembly instances. Inserting a part instance would not copy the sketch or the FeatureScript features.

**Rebuild the cabinet in a new FeatureScript.** That would reimplement the 13 tool studios. The library document is the source of truth, so the panel copies what is already there.

## What the copy changes

Before each POST the panel:

1. Points parameters that referenced the library tab's Job Settings feature at the Job Settings feature in the open Part Studio.
2. Assigns new feature ids and rewrites references inside the copied group to those ids. If Onshape returns a different id than the one we sent, later features in that insert are rewritten again. Whether the server keeps a client-supplied `featureId` is not confirmed. See [ASSUMPTIONS.md](ASSUMPTIONS.md).
3. Sets a room parameter when one exists (`parameterId` or `parameterName` contains "room" and the parameter is a string or enum). Otherwise it appends the room to the base sketch name.
4. On the base sketch, removes `FIX` constraints and constraints that reference geometry outside the sketch (`external…` parameters). Length, angle, and other local constraints stay, including horizontal and vertical, so the box stays square to the sketch axes but can still be dragged.
5. Moves sketch positions so the point named **Back left** lands on the vertex the user picked. The geometry fields it moves are the ones in the public client tests and the features guide: point `x`/`y`, line `pntX`/`pntY`, circle `xCenter`/`yCenter`. Directions (`dirX`, `xDir`) are not moved. ([client test](https://github.com/onshape-public/onshape-clients/blob/master/python/test/test_part_studios_api.py), [features guide](https://onshape-public.github.io/docs/api-adv/featureaccess/))
6. Points `sketchPlane` at the same default plane (Top, Front, or Right) in the target studio. Plane face ids come from the documented `qCreatedBy(makeId("Top"), EntityType.FACE)` script ([Evaluating FeatureScript](https://onshape-public.github.io/docs/api-adv/fs/)).
7. Replaces the microversion in a tool namespace `e{elementId}::m{microversionId}` with the microversion of the latest version of the tools document, and only when that element id is one of the tool Feature Studios. The `e` / `::m` shape is the one the features guide tells you to keep for a referenced studio. The latest version is chosen from `GET /api/v10/documents/d/{did}/versions` ([documents guide](https://onshape-public.github.io/docs/api-adv/documents/)).

The vertex coordinate uses `evVertexPoint`, which is in the FeatureScript standard library ([modeling](https://cad.onshape.com/FsDoc/modeling.html)). The selection itself is `requestSelection` with `entityTypeSpecifier: ['VERTEX']` ([element right panel](https://onshape-public.github.io/docs/app-dev/messages/element-right-panel/)).

## What a save writes

Save runs the same copy onto the chosen library tab. It remaps the job's Job Settings id to that tab's Job Settings id. Checked features are copied. Unchecked style and type parameters are omitted so the library feature can use its default. The namespaces on the copied features are the tool version record. A string parameter `outbackToolStamp` is also added to the sketch. If Onshape rejects the sketch because of that parameter, the save retries once without it. The namespaces remain either way.
