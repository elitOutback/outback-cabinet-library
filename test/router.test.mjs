import assert from "node:assert/strict";
import test from "node:test";
import { LIVE_OAUTH_REDIRECT } from "../supabase/functions/_shared/constants.mjs";
import { handleRequest } from "../supabase/functions/_shared/server.mjs";
import { createMemoryDb } from "./memory-db.mjs";

function env(values) {
  return (name) => values[name];
}

function mockFetch() {
  return async (url, options = {}) => {
    const href = String(url);
    if (href === "https://oauth.onshape.com/oauth/token") {
      const body = String(options.body || "");
      if (body.includes("grant_type=refresh_token")) {
        return json({ access_token: "refreshed", refresh_token: "refresh-2", expires_in: 3600 });
      }
      assert.match(body, new RegExp(`redirect_uri=${encodeURIComponent(LIVE_OAUTH_REDIRECT).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      return json({ access_token: "access", refresh_token: "refresh-1", expires_in: 3600 });
    }
    if (href === "https://cad.onshape.com/api/users/sessioninfo") {
      return json({ id: "user-1", email: "shop@outback.example", name: "Shop User" });
    }
    return json({ message: `unexpected ${href}` }, 500);
  };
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

test("keep-alive requires its token and then writes a heartbeat", async () => {
  const db = createMemoryDb();
  const deps = { env: env({ KEEPALIVE_TOKEN: "ping" }), fetch: mockFetch(), db };
  const denied = await handleRequest(request("/keep-alive"), deps);
  assert.equal(denied.status, 401);
  const ok = await handleRequest(request("/keep-alive", { headers: { "x-keep-alive-token": "ping" } }), deps);
  assert.equal(ok.status, 200);
  assert.equal(db.heartbeats(), 1);
});

test("library requires a session", async () => {
  const response = await handleRequest(request("/library"), {
    env: env({}),
    fetch: mockFetch(),
    db: createMemoryDb(),
  });
  assert.equal(response.status, 401);
});

test("sign-in exchange stores tokens and a user off the allow list cannot save", async () => {
  const db = createMemoryDb();
  const deps = {
    env: env({
      ONSHAPE_CLIENT_ID: "client",
      ONSHAPE_CLIENT_SECRET: "secret",
      TOKEN_ENCRYPTION_KEY: "encryption-secret",
      KEEPALIVE_TOKEN: "ping",
    }),
    fetch: mockFetch(),
    db,
  };
  const start = await handleRequest(request(
    `/oauth/start?return_to=${encodeURIComponent("https://elitoutback.github.io/outback-cabinet-library/")}&server=https://cad.onshape.com`,
  ), deps);
  assert.equal(start.status, 200);
  const started = await start.json();
  const state = new URL(started.authorizeUrl).searchParams.get("state");
  const exchange = await handleRequest(request("/oauth/exchange", {
    method: "POST",
    headers: { origin: "https://elitoutback.github.io" },
    body: { code: "auth-code", state },
  }), deps);
  assert.equal(exchange.status, 200);
  const signedIn = await exchange.json();
  assert.equal(signedIn.user.email, "shop@outback.example");
  assert.equal(signedIn.canEdit, false);
  const insert = await handleRequest(request("/insert", {
    method: "POST",
    headers: { "x-outback-session": signedIn.sessionToken, origin: "https://elitoutback.github.io" },
    body: {},
  }), deps);
  assert.equal(insert.status, 400);
  const save = await handleRequest(request("/preset/save", {
    method: "POST",
    headers: { "x-outback-session": signedIn.sessionToken, origin: "https://elitoutback.github.io" },
    body: {},
  }), deps);
  assert.equal(save.status, 403);
  const cors = save.headers.get("access-control-allow-origin");
  assert.equal(cors, "https://elitoutback.github.io");
});

test("oauth start rejects a return URL that is not the panel", async () => {
  const response = await handleRequest(request("/oauth/start?return_to=https://evil.example/steal"), {
    env: env({ ONSHAPE_CLIENT_ID: "client" }),
    fetch: mockFetch(),
    db: createMemoryDb(),
  });
  assert.equal(response.status, 400);
});
