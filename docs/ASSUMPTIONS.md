# Assumptions and checks Eli still has to run

Nothing in this file was executed against the CABINET LIBRARY document or a signed-in Onshape account. The code follows the public guides linked here. Where a guide does not specify a field, the code accepts a few likely names and records the failure instead of inventing a success.

## Confirmed from Onshape's docs

- Element right panel iframes, the action URL placeholders, and `applicationInit` before Onshape will send messages. [Extensions](https://onshape-public.github.io/docs/app-dev/extensions/), [element right panel](https://onshape-public.github.io/docs/app-dev/messages/element-right-panel/).
- `requestSelection` accepts `VERTEX`. The reply's field names are not documented on that page. The panel accepts `selectionId`, `id`, or `entityId`, and ignores a message whose status is `PENDING` or `STOPPED`.
- OAuth authorize and token URLs, authorization-code and refresh-token form bodies, redirect URI repeated on the token POST, 60-minute access tokens, and refresh tokens that last for the life of the grant. [OAuth](https://onshape-public.github.io/docs/auth/oauth/).
- Permission scopes are the application checkboxes `OAuth2Read`, `OAuth2Write`, and `OAuth2ReadPII`. A `scope` parameter on the authorize URL is not in that guide, so it is not sent.
- `company_id` on the authorize URL is documented for enterprise data. It is sent only when the panel's `companyId` query parameter is present and is not `cad`.
- `GET /api/users/sessioninfo` is the profile URL in the OAuth guide. The guide does not list the JSON fields. The code reads `id` or `userId`, `email` or `userEmail`, and `name`.
- Document elements, workspaces, versions (including a `microversion` field), and current microversion are generated-client endpoints. [documents guide](https://onshape-public.github.io/docs/api-adv/documents/), [DocumentsApi.md](https://github.com/onshape-public/onshape-clients/blob/master/python/docs/DocumentsApi.md). The microversion response object is not shown in the guide. The code accepts `microversion` or `microversionId`.
- Parts list with `withThumbnails=true` is in the [assemblies guide](https://onshape-public.github.io/docs/api-adv/assemblies/). Element thumbnail paths are in [ThumbnailsApi.md](https://github.com/onshape-public/onshape-clients/blob/master/python/docs/ThumbnailsApi.md). The allowed `{sz}` values are not listed. The code tries `300x300`, then the path with no size.
- Feature GET/POST and the sketch plane script are in the features and FeatureScript guides. Default API version in this repo is `v10` because that is what the current documents guide uses. The features page also shows `v9` and `v17`. `ONSHAPE_API_VERSION` changes all of those calls together, which matches the guide's rule that a GET and a POST should use the same version.
- REST calls use the `server` query parameter when it is `https` and the host is `onshape.com` or a subdomain. The API intro says enterprise accounts use `companyName.onshape.com`. Other hosts are rejected.

## Not confirmed on a live model

These are the first things to check with one real insert and one real save.

1. **Cabinet grouping.** A new cabinet starts at each top-level sketch. A sketch named with a leading `+` stays in the current cabinet. Subfeatures stay inside their parent feature. If Eli's tabs use extra top-level sketches inside one cabinet, those will show up as separate cards until the extra sketches are renamed.
2. **Job Settings identity.** A feature matches if its name contains "Job Settings", its `featureType` contains "jobsettings", or the name starts with `01` and contains "setting". The actual `featureType` string from `01 Job Settings` was not read.
3. **Room parameter.** Any string or enum parameter whose id or name contains "room" is set to the text the user typed. If the tools use a different id, the room is written onto the sketch name instead, and the insert warning says so.
4. **Back-left corner and plane axes.** A point named "Back left" is authoritative. Otherwise the corner at minimum sketch X and maximum sketch Y is used. World-to-sketch is Top → (x, y), Front → (x, z), Right → (y, z). That axis mapping is not in the API guide. If a cabinet mirrors, the named point still moves by the same delta, so fixing the name fixes which corner moves, but a wrong axis mapping would offset it. Dragging still works because position locks were removed.
5. **Sketch geometry coverage.** Only point `x`/`y`, line `pntX`/`pntY`, and `xCenter`/`yCenter` are translated. Arcs or splines that store their position under other field names will not move. The solver may then fight the dimensions. The insert warning is the signal to look at the sketch JSON.
6. **Cross-document namespace.** Replacing the 24-character id after `::m` keeps whatever prefix Onshape stored, including a document id if one is already there. The employee note on [forum 18560](https://forum.onshape.com/discussion/18560/how-do-i-add-a-custom-feature-i-wrote-in-featurescript-to-my-partstudio-using-the-api) says a cross-document feature needs the full namespace. This code does not build a new namespace shape. Compare one hand-inserted feature's `namespace` with the value the panel writes. Use `RETARGET_TOOLS=false` until they match.
7. **Which microversion a version row refers to.** `getDocumentVersions` returns `microversion`. It is not documented that this is the same id the feature `namespace` stores after `::m`. If retargeting breaks features, turn it off. Unpublished edits are not "current" until someone creates a version.
8. **`outbackToolStamp`.** An extra string parameter on the sketch may be rejected. Save retries once without it. The namespaces on the custom features are the record that does not depend on this parameter.
9. **Client-supplied `featureId`.** Examples in the features guide include a `featureId`. If Onshape replaces it, the panel rewrites later features in that same insert. References that are not a string containing the old id will be missed.
10. **Part thumbnail JSON.** The parts example in the assemblies guide does not show the thumbnail object. The code uses a thumbnail `href` when one is present and otherwise uses the element thumbnail.
11. **FeatureScript map return.** The plane script asks for Top, Front, and Right in one call, using the documented `transientQueriesToStrings` expression. The guide's examples return one array. If the combined script fails, the insert continues and says the plane was not resolved.
12. **`evVertexPoint` through the REST eval endpoint.** The function is standard library. The eval body passes the selection id the same way the features guide passes `queries.id`. The JSON shape of the returned vector is handled for a map of numbers or an array of three numbers. Any other shape stops the insert rather than placing the cabinet at the wrong point.
13. **Integrated Cloud App** is the application type recommended because the UI is embedded. The developer page lists the type names and does not say which one unlocks the Extensions tab.

## Company ownership

The Supabase project belongs in the existing Outback Customs org. The Onshape OAuth application belongs in Company settings so the company owns it and the calls count against the company limit. This GitHub repo is `elitOutback/outback-cabinet-library`. Moving it to a company GitHub organization is a GitHub setting. It is not required for the panel to run.
