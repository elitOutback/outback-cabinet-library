import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LIBRARY_DOCUMENT_ID } from "../supabase/functions/_shared/constants.mjs";
import { handleRequest } from "../supabase/functions/_shared/server.mjs";
import { createMemoryDb } from "./memory-db.mjs";

const workspaceId = "a".repeat(24);
const microversion = "b".repeat(24);
const elementId = "c".repeat(24);
const toolMicroversion = "d".repeat(24);
const jobId = "1".repeat(24);
const jobWorkspaceId = "2".repeat(24);
const jobElementId = "3".repeat(24);

const cabinetFeatures = {
  features: [
    { featureId: "job1", name: "01 Job Settings", featureType: "jobSettings", parameters: [] },
    {
      btType: "BTMSketch-151",
      featureType: "newSketch",
      featureId: "sketch1",
      name: "Sink base",
      parameters: [
        {
          btType: "BTMParameterQueryList-148",
          parameterId: "sketchPlane",
          queries: [{ btType: "BTMIndividualQuery-138", deterministicIds: ["TOPFACE"] }],
        },
      ],
      entities: [{ btType: "BTMSketchPoint-158", entityId: "backLeft", name: "Back left", x: 0, y: 0 }],
      constraints: [],
    },
  ],
};

function env(values) {
  return (name) => values[name];
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function onshapeResponse(url, options) {
  const path = new URL(String(url)).pathname;
  const method = options.method || "GET";
  if (path.endsWith("/workspaces")) return json([{ id: workspaceId, name: "Main" }]);
  if (path.endsWith("/currentmicroversion")) return json({ microversion });
  if (path.endsWith("/elements")) {
    return json([
      { id: elementId, name: "Kitchen Base", elementType: "PARTSTUDIO" },
      { id: "e".repeat(24), name: "01 Job Settings", elementType: "FEATURESTUDIO" },
    ]);
  }
  if (path.endsWith("/versions")) {
    return json([{ id: "v".repeat(24), name: "v1", microversion: toolMicroversion, createdAt: "2026-01-01T00:00:00.000Z" }]);
  }
  if (path.endsWith("/featurescript")) {
    return json({ result: { btType: "BTFSValueMap", value: {} } });
  }
  if (path.endsWith("/features") && method === "POST") return json({ feature: { featureId: "Fposted" } });
  if (path.endsWith("/features")) return json(cabinetFeatures);
  return json({ message: `unexpected ${method} ${path}` }, 500);
}

function mockFetch() {
  return async (url, options = {}) => {
    const href = String(url);
    if (href === "https://oauth.onshape.com/oauth/token") {
      return json({ access_token: "access", refresh_token: "refresh-1", expires_in: 3600 });
    }
    if (href === "https://cad.onshape.com/api/users/sessioninfo") {
      return json({ id: "user-1", email: "shop@outback.example", name: "Shop User" });
    }
    if (href.startsWith("https://cad.onshape.com/")) return onshapeResponse(href, options);
    return json({ message: `unexpected ${href}` }, 500);
  };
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
  assert.equal(exchange.status, 200, JSON.stringify(await exchange.clone().json()));
  return (await exchange.json()).sessionToken;
}

test("library load, insert, and save call the document-id helpers with deps", async () => {
  const deps = {
    env: env({
      ONSHAPE_CLIENT_ID: "client",
      ONSHAPE_CLIENT_SECRET: "secret",
      TOKEN_ENCRYPTION_KEY: "encryption-secret",
      LIBRARY_WORKSPACE_ID: workspaceId,
      SAVE_ALLOWLIST: "shop@outback.example",
    }),
    fetch: mockFetch(),
    db: createMemoryDb(),
  };
  const session = await signIn(deps);
  const headers = { "x-outback-session": session, origin: "https://elitoutback.github.io" };

  const library = await handleRequest(request("/library", { headers }), deps);
  const listed = await library.json();
  assert.equal(library.status, 200, listed.error);
  assert.equal(listed.documentId, DEFAULT_LIBRARY_DOCUMENT_ID);
  assert.equal(listed.workspaceId, workspaceId);
  assert.equal(listed.categories[0].name, "Kitchen Base");
  assert.equal(listed.categories[0].cabinets[0].name, "Sink base");

  const insert = await handleRequest(request("/insert", {
    method: "POST",
    headers,
    body: {
      libraryElementId: elementId,
      cabinetId: "sketch1",
      room: "Kitchen",
      dryRun: true,
      target: { documentId: jobId, workspaceId: jobWorkspaceId, elementId: jobElementId },
    },
  }), deps);
  const preview = await insert.json();
  assert.equal(insert.status, 200, preview.error);
  assert.equal(preview.dryRun, true);
  assert.ok(preview.featureCount >= 1);
  assert.equal(preview.toolVersion.microversion, toolMicroversion);
  assert.equal((preview.warnings || []).some((warning) => String(warning).includes("env is not a function")), false);

  const save = await handleRequest(request("/save", {
    method: "POST",
    headers,
    body: {
      source: { documentId: jobId, workspaceId: jobWorkspaceId, elementId: jobElementId },
      cabinetId: "sketch1",
      featureIds: ["sketch1"],
      styleKeys: [],
      targetElementId: elementId,
      name: "Sink base",
    },
  }), deps);
  const saved = await save.json();
  assert.equal(save.status, 200, saved.error);
  assert.equal(saved.ok, true);
  assert.equal(saved.category, "Kitchen Base");
});
