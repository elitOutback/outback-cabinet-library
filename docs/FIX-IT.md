# Fix it

One page for when the panel misbehaves. Details of what is still unproven against a live model are in [ASSUMPTIONS.md](ASSUMPTIONS.md).

| What you see | What to do |
| --- | --- |
| Blank panel, or "no Supabase config" | The Pages deploy did not get `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Add those GitHub Actions secrets and re-run the Pages workflow. |
| Sign-in window never returns | The redirect URL on the OAuth app must be exactly `https://elitoutback.github.io/outback-cabinet-library/oauth/callback.html` (and the `/test/oauth/callback.html` URL if you use the test panel). Allow pop-ups. Third-party cookies must be allowed for Onshape apps ([OAuth guide](https://onshape-public.github.io/docs/auth/oauth/)). |
| "Sign-in expired" or immediate 401 | The refresh token was revoked or the client secret changed. Sign in again. If it keeps failing, Bubba rotates `ONSHAPE_CLIENT_SECRET` and redeploys the function. |
| Cannot save to the library | You can still browse and insert. Saving needs your email or Onshape user id in `save_allowlist` (or the `SAVE_ALLOWLIST` secret). Bubba adds a row if you should be able to save. Sign out and sign in after that. |
| Library is empty | The signed-in user cannot read document `ffb2d7d79c6f1acfbfdcffac`, or the category tabs are not Part Studios. Share the company document with the user. |
| Library is stale | Click **Refresh library**. A save already clears the cache. |
| "no Job Settings feature" | The open Part Studio needs a feature whose name contains "Job Settings" (the usual name is `01 Job Settings`) before an insert. |
| Cabinet lands in the wrong place | Name the base sketch point `Back left` and insert again. The min-X / max-Y fallback is only a guess about sketch orientation. If the sketch is not on Top, Front, or Right, the panel does not move it. Drag the sketch. It is not fixed. |
| Insert adds some features, then stops | The error names the feature Onshape rejected. Delete the features that did get added (they use the library names), then fix that feature. A common cause is a query that still points at geometry in the library studio. |
| Features come in on the old tools | Create a **version** of the tools document. Insert reads the latest version, not unpublished workspace edits. Set Supabase secret `RETARGET_TOOLS` to `false` to keep the saved namespace instead. |
| Onshape says the namespace is wrong | The panel only replaces the microversion in an `e{elementId}::m{microversion}` namespace, which is the shape in the [features guide](https://onshape-public.github.io/docs/api-adv/featureaccess/) decal example. A cross-document namespace may need a fuller form. Turn `RETARGET_TOOLS` off, insert once, and compare `namespace` on a feature you added by hand in a different document. |
| Save says the test panel cannot write | The destination tab name must start with `TEST`. The live panel does not have that limit. |
| Two cabinets appear where there was one | An extra top-level sketch started a new cabinet. Rename that sketch so it starts with `+`. |
| Supabase project is paused | Run the GitHub **Keep alive** workflow, or open the Supabase dashboard and restore the project. The schedule is Monday and Thursday. Confirm `KEEPALIVE_TOKEN` matches in GitHub and Supabase. |
| Pages shows an old panel | `main` deploys the live site. `test` deploys `/test/` only. Re-run Pages if the secrets were added after the push. |
| API limit errors | Warm browses are one microversion call. Do not leave **Refresh library** on a timer. An insert posts once per feature. That cost is documented in [INSERT-APPROACH.md](INSERT-APPROACH.md). |

The Onshape client secret, encryption key, and service role key stay in Supabase secrets. The anon key is in the built page because the browser has to call the function. It cannot read the token tables.
