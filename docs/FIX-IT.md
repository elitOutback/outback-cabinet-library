# Fix it

| What you see | What to do |
| --- | --- |
| Blank panel, or "no Supabase config" | The Pages deploy did not get `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Add those GitHub Actions secrets and re-run the Pages workflow. |
| Sign-in window never returns | The redirect URL on the OAuth app must be exactly `https://elitoutback.github.io/outback-cabinet-library/oauth/callback.html` (and the `/test/` one if you use the test panel). Allow pop-ups. |
| "Sign-in expired" | Sign in again. If it keeps failing, Bubba rotates `ONSHAPE_CLIENT_SECRET` and redeploys the function. |
| A teammate cannot see Cabinets | Company settings → Applications, and assign that user or their team to Outback Cabinet Library. |
| Cannot save | You can still browse and insert. Saving needs your email or Onshape user id on `save_allowlist` (or `SAVE_ALLOWLIST`). |
| The preset maker is not the shop copy | Save and insert will not write. Run `node scripts/sync-preset-core.mjs` with the Preset Maker's `app/src` folder, then deploy the function again. |
| Library is empty | No presets have been saved yet, or this sign-in cannot read the database. An empty library is normal on a fresh start. It does not call Onshape. |
| The cabinet went in red | Press **Why?** (one call). If the Part Studio has no Job Settings, add one and insert again. You can also delete the red feature. |
| Went in with a warning | Press **Why?** The cabinet is in. The warning is usually a note the preset wrote. |
| Saved, but not published yet | Press **Publish** on the card. That versions the presets document and reads the new tab. |
| The tools document has no tab named "…" | The cabinet uses a tool whose tab name is not in Custom Cabinet Tool. Nothing was written. Rename is not guessed. |
| "The preset tab didn't take the code" | Nothing changed. Read the Onshape sentence in the message. Save again after it is fixed. |
| A feature says NOT COPIED | That feature was left out on purpose (a derived part, or something only a Part Studio can do). The cabinet can still be saved. The card keeps the note. |
| A countertop or orphan is named and not in a cabinet | It is tied to two cabinets, or to none. It is not put in a preset. Tick it by hand in the Preset Maker page if you want it. |
| "Tools are newer – update presets?" | The cabinet tools have a newer version than the presets. Someone on the shop list presses **Update presets** (about 3 to 5 Onshape calls; it writes the presets document). **Not now** leaves the presets as they are. Cabinets already in jobs stay as they are. |
| A preset went red after an update | Press **Use previous version** on its card (no Onshape call). It goes back to the version it pointed at before, or the last one that went in without an error. Then tell Eli which preset. |
| The panel was fixed, presets already match the tools | **Rebuild presets** rebuilds every preset with the current tools even when the version matches (about 3 to 5 calls). |
| Supabase project is paused | Run the GitHub **Keep alive** workflow, or restore the project in the Supabase dashboard. |
| Pages shows an old panel | `main` deploys the live site. `test` deploys `/test/` only. |

The Onshape client secret, encryption key, and service role key stay in Supabase secrets. The anon key is in the built page because the browser has to call the function. It cannot read the token tables.
