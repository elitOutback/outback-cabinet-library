# Outback Cabinet Library

Right-side Onshape panel for Outback Customs. The shop browses cabinets in the shared **CABINET LIBRARY** document (`ffb2d7d79c6f1acfbfdcffac`), inserts one into the job that is open, and saves a cabinet from a job back into a library tab.

The panel is a static site on GitHub Pages. A Supabase Edge Function holds the Onshape OAuth client secret, refreshes tokens, and proxies the Onshape REST API. Each person signs in with their own Onshape account. The library document stays the source of truth. The database only stores sign-in sessions, the allow list, and a cache.

| | URL |
| --- | --- |
| Live panel | https://elitoutback.github.io/outback-cabinet-library/ |
| Test panel | https://elitoutback.github.io/outback-cabinet-library/test/ |
| Live OAuth redirect | https://elitoutback.github.io/outback-cabinet-library/oauth/callback.html |
| Test OAuth redirect | https://elitoutback.github.io/outback-cabinet-library/test/oauth/callback.html |

Shop how-to: [docs/HOW-TO.md](docs/HOW-TO.md). When something breaks: [docs/FIX-IT.md](docs/FIX-IT.md). Why features are copied instead of derived: [docs/INSERT-APPROACH.md](docs/INSERT-APPROACH.md). Behavior that is not confirmed against a live Onshape account: [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md).

## What Bubba does

Bubba creates the Supabase project in the existing **Outback Customs** org (free plan) and connects GitHub.

1. In the Supabase dashboard, create a project in the Outback Customs org. Pick a US region close to the shop. Copy the project ref (the subdomain of `https://YOUR_PROJECT.supabase.co`).
2. Open the SQL editor and run [supabase/migrations/001_init.sql](supabase/migrations/001_init.sql). That creates the session, cache, heartbeat, and allow-list tables. Row Level Security is on and there are no policies, so the public anon key cannot read tokens.
3. Install the [Supabase CLI](https://supabase.com/docs/guides/cli), then from this repo:

   ```bash
   supabase login
   supabase link --project-ref YOUR_PROJECT
   supabase secrets set \
     ONSHAPE_CLIENT_ID=from-eli \
     ONSHAPE_CLIENT_SECRET=from-eli \
     TOKEN_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
     KEEPALIVE_TOKEN="$(openssl rand -hex 24)" \
     LIBRARY_DOCUMENT_ID=ffb2d7d79c6f1acfbfdcffac
   supabase functions deploy api
   ```

   Do not pass `--no-verify-jwt`. [supabase/config.toml](supabase/config.toml) sets `verify_jwt = true`. The panel sends the anon key. Onshape tokens never go to the browser.

   `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to the function by Supabase. You do not paste the service role key into the repo.

4. Optional secrets, only if the defaults are wrong:

   | Secret | When to set it |
   | --- | --- |
   | `LIBRARY_WORKSPACE_ID` | Skip the workspace lookup and pin the library workspace. |
   | `TOOLS_DOCUMENT_ID` | Feature Studios live in a document other than CABINET LIBRARY. |
   | `ONSHAPE_API_VERSION` | Default `v10`. The features guide also shows `v9` and `v17` examples. If a call says the version is wrong, set the version Glassworks shows for `addPartStudioFeature`. |
   | `RETARGET_TOOLS` | Set to `false` to insert cabinets on the tool version they were saved with. |
   | `SAVE_ALLOWLIST` | Comma-separated emails or Onshape user ids, used in addition to the table below. |
   | `EXTRA_ORIGINS` | Extra browser origins allowed to call the function, comma-separated. |

5. Add the people who may save cabinets into the library. Anyone who signs in can browse and insert. Only rows in this table, plus the `SAVE_ALLOWLIST` secret, can save.

   ```sql
   insert into save_allowlist (email, note)
   values ('eli@example.com', 'Eli'), ('bubba@example.com', 'Bubba');
   ```

   Use the email Onshape returns for that user. If a person has no email on the session, insert `onshape_user_id` instead (it is stored on `app_sessions` after they sign in).

6. In this GitHub repo, add Actions secrets (Settings → Secrets and variables → Actions):

   | Secret | Value |
   | --- | --- |
   | `SUPABASE_URL` | `https://YOUR_PROJECT.supabase.co` |
   | `SUPABASE_ANON_KEY` | Project Settings → API → anon public key |
   | `KEEPALIVE_TOKEN` | The same string you set as the Supabase secret |

7. Turn on GitHub Pages: Settings → Pages → Build and deployment → Source: **Deploy from a branch**. Branch: `gh-pages`, folder: `/ (root)`. The Pages workflow creates that branch. It does not run until `main` (or `test`) is pushed and the three secrets exist.
8. After the first live deploy, create the test line from `main` and push it. That deploys the same build to `/test/` with a TEST banner.

   ```bash
   git checkout main
   git pull
   git checkout -b test
   git push -u origin test
   ```

   Day to day, merge finished work to `test` first. The shop keeps using the live panel. When the test panel is good, merge `test` into `main`.

The keep-alive workflow runs Monday and Thursday at 15:00 UTC. Supabase pauses a free project after about seven days without database activity. Two pings a week still fit in that window if one run is missed. You can also run the **Keep alive** workflow by hand.

## What Eli does

Register the OAuth application on the **company** account, not under My Account. Applications created in Company settings are owned by the company and count against the company API limit. Applications created in My Account are owned by the user and count against that user's limit. ([Onshape OAuth guide](https://onshape-public.github.io/docs/auth/oauth/), "Register the app".)

1. Onshape → company menu → Company settings → Developer → OAuth applications → Create new OAuth application.
2. Fill in:

   | Field | Value |
   | --- | --- |
   | Name | Outback Cabinet Library |
   | Primary format | `com.outbackcustoms.cabinetlibrary` |
   | Summary | Browse, insert, and save Outback Customs cabinets. |
   | Redirect URLs | Both URLs in the table at the top of this file. Exact match, `https`, no trailing slash. |
   | Application type | Integrated Cloud App. The panel is an iframe inside Onshape. If that type has no Extensions tab, use the type that does and leave the other fields the same. |
   | OAuth URL | `https://elitoutback.github.io/outback-cabinet-library/` |
   | Permissions | **OAuth2ReadPII**, **OAuth2Read**, **OAuth2Write** |

   Do not enable OAuth2Delete, OAuth2Purchase, or OAuth2Share. The permission checkboxes are the scopes. The Onshape OAuth guide does not document a `scope` query parameter on the authorize URL, so this app does not send one. Copy the client id and the client secret once. The secret is shown only at creation. Send both to Bubba for the Supabase secrets. Do not commit them.

3. On that application, open Extensions → Add extension.

   | Field | Value |
   | --- | --- |
   | Name | Cabinets |
   | Location | Element right panel |
   | Context | Part Studio |
   | Action URL | See below. This location does not use an action type. |

   Live action URL (one line):

   ```text
   https://elitoutback.github.io/outback-cabinet-library/?documentId={$documentId}&workspaceOrVersion={$workspaceOrVersion}&workspaceOrVersionId={$workspaceOrVersionId}&elementId={$elementId}
   ```

   For a trial that the shop is not using yet, add a second extension only if Onshape allows a second right panel on the same app. If it does not, point this extension at the test action URL until you are ready, then switch it back to the live URL. Test action URL:

   ```text
   https://elitoutback.github.io/outback-cabinet-library/test/?documentId={$documentId}&workspaceOrVersion={$workspaceOrVersion}&workspaceOrVersionId={$workspaceOrVersionId}&elementId={$elementId}
   ```

   The `{$...}` tokens are the ones documented for the element right panel. Onshape also appends `server`, `companyId`, `userId`, `locale`, and `clientId`. ([Extensions](https://onshape-public.github.io/docs/app-dev/extensions/))

4. Assign the app to the Outback team in Developer settings. Each person still has to click **Sign in** in the panel once and choose Authorize. They can revoke that later under My account → Applications.
5. Confirm the CABINET LIBRARY document is owned by the company and shared with the people who will use it. Anyone who can open it can browse and insert after they sign in. Saving into the library also requires the allow list Bubba maintains.
6. After the first real insert, open the new features and confirm the base sketch landed on the point you picked and that Job Settings points at the job's feature, not the library's. The checks in [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md) are the ones that could not be run without a signed-in Onshape account.

## Library shape the panel expects

- Category tabs are Part Studios. `Kitchen Base` is a category.
- Feature Studios named `01 Job Settings` through `13 Countertop` are the tools. They are not categories. If they live in another document, set `TOOLS_DOCUMENT_ID`.
- Each category tab has one Job Settings feature (name contains "Job Settings", or starts with `01` and contains "setting").
- A cabinet starts at each top-level sketch. Features after that sketch belong to it until the next sketch. A sketch whose name starts with `+` stays in the previous cabinet.
- Name the base sketch's back-left point **Back left**. If that point is missing, the panel uses the corner at minimum X and maximum Y. That fallback is an assumption.

## API calls

The cache is reused until the library document's microversion changes. A warm browse is one `currentmicroversion` read. A refresh is one elements call plus one features call per Part Studio tab. Thumbnails are loaded when a card is shown and then stored. There is no documented call that adds several features at once; the working body is one `feature` object per POST ([features guide](https://onshape-public.github.io/docs/api-adv/featureaccess/), and [forum 26720](https://forum.onshape.com/discussion/26720/how-to-use-the-api-to-execute-a-featurescript-to-create-a-custom-feature)). An insert therefore posts once per feature.

## Local checks

```bash
npm test
```

`npm test` covers grouping, placement, OAuth body encoding, the allow list, cache freshness, and the sign-in routes with a fake database. It does not call Onshape.

To preview the panel, copy `frontend/config.example.js` to `frontend/config.js`, fill in the Supabase URL and anon key, and serve the `frontend` folder. The Onshape iframe will not be present, so picking a point will not work outside Onshape.
