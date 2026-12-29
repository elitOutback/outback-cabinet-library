import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handleRequest } from "../supabase/functions/_shared/server.mjs";
import { createMemoryDb } from "./memory-db.mjs";

function env(values) {
  return (name) => values[name];
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function request(path, { method = "GET", headers = {}, body } = {}) {
  return new Request(`https://project.supabase.co/functions/v1/api${path}`, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body),
  });
}

async function signIn(deps) {
  const start = await handleRequest(request(
    `/oauth/start?return_to=${encodeURIComponent("https://elitoutback.github.io/outback-cabinet-library/test/")}&server=https://cad.onshape.com`,
    { headers: { "x-outback-channel": "test" } },
  ), deps);
  const started = await start.json();
  const state = new URL(started.authorizeUrl).searchParams.get("state");
  const exchange = await handleRequest(request("/oauth/exchange", {
    method: "POST",
    headers: { "x-outback-channel": "test", origin: "https://elitoutback.github.io" },
    body: { code: "auth-code", state },
  }), deps);
  const payload = await exchange.json();
  return payload.sessionToken;
}

test("POST /partstudio/features requires a session", async () => {
  const res = await handleRequest(request("/partstudio/features", {
    method: "POST",
    body: { documentId: "46dbaab4478a0c3544c7b3f2", workspaceId: "b333a058d55aad0c236b86a1", elementId: "111122223333444455556666" },
  }), { env: env({}), fetch: async () => json({}, 500), db: createMemoryDb() });
  assert.equal(res.status, 401);
});

test("POST /partstudio/features makes exactly 1 Onshape API call and returns features + calls: 1", async () => {
  const seen = [];
  const db = createMemoryDb();
  const deps = {
    env: env({
      ONSHAPE_CLIENT_ID: "client",
      ONSHAPE_CLIENT_SECRET: "secret",
      TOKEN_ENCRYPTION_KEY: "encryption-secret",
    }),
    db,
    fetch: async (url) => {
      const href = String(url);
      if (href === "https://oauth.onshape.com/oauth/token") {
        return json({ access_token: "access", refresh_token: "refresh-1", expires_in: 3600 });
      }
      if (href === "https://cad.onshape.com/api/users/sessioninfo") {
        return json({ id: "user-1", email: "eli@outbackcustoms.com", name: "Eli Travis" });
      }
      seen.push(href);
      return json({
        sourceMicroversion: "mv123",
        serializationVersion: "1.2.15",
        features: [
          {
            featureId: "F_EXT_1",
            name: "Panel Tool",
            suppressionState: {
              btType: "BTMSuppressionStateExpression-1811",
              value: { expression: "#Dinette_Ext_Top==1" },
            },
          },
        ],
      });
    },
  };
  const token = await signIn(deps);

  // Rejects missing IDs with 400 and 0 API calls
  const bad = await handleRequest(request("/partstudio/features", {
    method: "POST",
    headers: { "x-outback-session": token, "x-outback-channel": "test" },
    body: { documentId: "46dbaab4478a0c3544c7b3f2" },
  }), deps);
  assert.equal(bad.status, 400);
  assert.equal(seen.length, 0);

  // Valid request makes exactly 1 Onshape call with rollbackBarIndex=-1&noSketchGeometry=false
  const ok = await handleRequest(request("/partstudio/features", {
    method: "POST",
    headers: { "x-outback-session": token, "x-outback-channel": "test" },
    body: {
      documentId: "46dbaab4478a0c3544c7b3f2",
      workspaceOrVersion: "w",
      workspaceId: "b333a058d55aad0c236b86a1",
      elementId: "111122223333444455556666",
    },
  }), deps);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.calls, 1);
  assert.equal(seen.length, 1);
  assert.equal(
    seen[0],
    "https://cad.onshape.com/api/v10/partstudios/d/46dbaab4478a0c3544c7b3f2/w/b333a058d55aad0c236b86a1/e/111122223333444455556666/features?rollbackBarIndex=-1&noSketchGeometry=false",
  );
  assert.equal(body.features.length, 1);
  assert.equal(body.features[0].featureId, "F_EXT_1");
  assert.equal(body.sourceMicroversion, "mv123");
});

test("test panel frontend replaces Browse/Insert/Save with Preset Maker and has no bot names", () => {
  const html = readFileSync(new URL("../frontend/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../frontend/js/app.js", import.meta.url), "utf8");
  assert.match(html, /Outback Preset Maker <span class="ver-badge"/);
  assert.match(html, /id="tabMake"/);
  assert.match(html, /id="tabUpdate"/);
  assert.match(html, /id="calls-badge"/);
  assert.doesNotMatch(html, /data-tab="browse"|data-tab="save"/i);
  assert.doesNotMatch(app, /api\.library\(|api\.insert\(|api\.save\(|api\.regenerate\(/);
  for (const text of [html, app]) {
    assert.doesNotMatch(text, /\b(BRIDGET|Bubba|Buster)\b/i);
  }
});
