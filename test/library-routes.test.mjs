import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LIBRARY_DOCUMENT_ID, DEFAULT_TOOLS_DOCUMENT_ID } from "../supabase/functions/_shared/constants.mjs";
import { handleRequest } from "../supabase/functions/_shared/server.mjs";
import { createMemoryDb } from "./memory-db.mjs";
import { CASE_EL, CASE_MV, OPEN_EL, OPEN_MV, jobFeatures, specs } from "./fixtures.mjs";

const workspaceId = "a".repeat(24);
const microversion = "b".repeat(24);
const elementId = "c".repeat(24);
const toolMicroversion = "d".repeat(24);
const jobId = "1".repeat(24);
const jobWorkspaceId = "2".repeat(24);
const jobElementId = "3".repeat(24);

const versionId = "9".repeat(24);
let posted = 0;
let failPostAt = 0;
// "Update all to latest tools": a newer tools version, the library features as updated, and an
// optional feature that errors on the newer version.
const newerId = "8".repeat(24);
let newer = false;
let libraryLive = null;
let badOnNewer = null;
let updates = [];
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
  if (path.includes(`/v/${newerId}/elements`)) {
    return json([{ id: CASE_EL, microversionId: "e".repeat(24) }, { id: OPEN_EL, microversionId: "f".repeat(24) }]);
  }
  if (path.includes(DEFAULT_LIBRARY_DOCUMENT_ID) && path.endsWith("/updatereferences") && method === "POST") {
    const mvs = { [versionId]: { [CASE_EL]: CASE_MV, [OPEN_EL]: OPEN_MV }, [newerId]: { [CASE_EL]: "e".repeat(24), [OPEN_EL]: "f".repeat(24) } };
    for (const update of JSON.parse(options.body).referenceUpdates) {
      const to = update.toReference;
      updates.push(update);
      libraryLive = libraryLive.map((feature) => {
        if (!update.idsToUpdate.includes(feature.nodeId)) return feature;
        const text = JSON.stringify(feature).replace(
          new RegExp(`d${to.documentId}::v[0-9a-f]{24}::e${to.elementId}::m[0-9a-f]{24}`, "g"),
          `d${to.documentId}::v${to.versionId}::e${to.elementId}::m${mvs[to.versionId][to.elementId]}`,
        );
        return JSON.parse(text);
      });
    }
    return new Response("", { status: 200 });
  }
  if (path.includes(`/v/${versionId}/elements`)) {
    return json([{ id: CASE_EL, microversionId: CASE_MV }, { id: OPEN_EL, microversionId: OPEN_MV }]);
  }
  if (path.endsWith("/elements")) {
    return json([
      { id: elementId, name: "Kitchen Base", elementType: "PARTSTUDIO", microversionId: microversion },
      { id: CASE_EL, name: "Cabinet Case", elementType: "FEATURESTUDIO", microversionId: CASE_MV },
    ]);
  }
  if (path.endsWith("/versions")) {
    const rows = [{ id: versionId, name: "Round 1", createdAt: "2026-01-01T00:00:00.000Z" }];
    if (newer) rows.push({ id: newerId, name: "Round 2", createdAt: "2026-02-01T00:00:00.000Z" });
    return json(rows);
  }
  if (path.endsWith("/featurespecs")) return json(specs()[0]);
  if (path.endsWith("/featurescript")) {
    const script = JSON.parse(options.body || "{}").script || "";
    if (script.includes("QueryType.TRANSIENT")) {
      const v = (x) => ({ btType: "BTFSValue", value: x });
      const entry = (k, x) => ({ key: v(k), value: x });
      if (script.includes('"GONE"')) return json({ result: { btType: "BTFSValueMap", value: [entry("found", v(false))] } });
      if (script.includes('"MCPICK"')) return json({ result: { btType: "BTFSValueMap", value: [entry("found", v(true)), entry("kind", v("mate connector"))] } });
      return json({ result: { btType: "BTFSValueMap", value: [entry("found", v(true)), entry("kind", v("vertex")), entry("p", { btType: "BTFSValueArray", value: [v(0.1), v(0.2), v(0)] })] } });
    }
    return json({ result: { btType: "com.belmonttech.serialize.fsvalue.BTFSValueMap", value: [] } });
  }
  if (path.endsWith("/features") && method === "POST") {
    posted += 1;
    const status = posted === failPostAt ? "ERROR" : "OK";
    return json({ feature: { featureId: `Fposted${posted}`, name: "x" }, featureState: { featureStatus: status } });
  }
  if (path.endsWith("/features") && path.includes(DEFAULT_LIBRARY_DOCUMENT_ID)) {
    // a library tab points at a version of the tools document
    const text = JSON.stringify(jobFeatures())
      .replaceAll(`e${CASE_EL}::m${CASE_MV}`, `d${DEFAULT_TOOLS_DOCUMENT_ID}::v${versionId}::e${CASE_EL}::m${CASE_MV}`)
      .replaceAll(`e${OPEN_EL}::m${OPEN_MV}`, `d${DEFAULT_TOOLS_DOCUMENT_ID}::v${versionId}::e${OPEN_EL}::m${OPEN_MV}`);
    if (!newer) return json({ features: JSON.parse(text) });
    if (!libraryLive) libraryLive = JSON.parse(text).map((feature) => ({ ...feature, nodeId: `N${feature.featureId}` }));
    const featureStates = {};
    for (const feature of libraryLive) {
      const bad = feature.featureId === badOnNewer && JSON.stringify(feature).includes(newerId);
      featureStates[feature.featureId] = { featureStatus: bad ? "ERROR" : "OK" };
    }
    return json({ features: structuredClone(libraryLive), featureStates });
  }
  if (path.endsWith("/features")) return json({ features: jobFeatures() });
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
  assert.deepEqual(listed.categories[0].cabinets.map((cabinet) => cabinet.name), ["Sink base", "Tall pantry"]);
  const cabinetId = listed.categories[0].cabinets[0].id;

  const job = await handleRequest(request(`/job?documentId=${jobId}&workspaceId=${jobWorkspaceId}&elementId=${jobElementId}`, { headers }), deps);
  const jobBody = await job.json();
  assert.equal(job.status, 200, jobBody.error);
  assert.equal(jobBody.cabinets[0].features.length, 6);
  assert.deepEqual(jobBody.cabinets[0].overrides.groups.map((group) => group.label), ["Leave out bottom: On", "Front type: Drawer"]);

  const insert = await handleRequest(request("/insert", {
    method: "POST",
    headers,
    body: {
      libraryElementId: elementId,
      cabinetId,
      room: "Kitchen",
      anchorSelectionId: "JHO",
      dryRun: true,
      target: { documentId: jobId, workspaceId: jobWorkspaceId, elementId: jobElementId },
    },
  }), deps);
  const preview = await insert.json();
  assert.equal(insert.status, 200, preview.error);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.featureCount, 6);
  assert.equal(preview.toolVersion.id, versionId);

  const realInsert = await handleRequest(request("/insert", {
    method: "POST",
    headers,
    body: {
      libraryElementId: elementId,
      cabinetId,
      requestId: "once-1",
      target: { documentId: jobId, workspaceId: jobWorkspaceId, elementId: jobElementId },
    },
  }), deps);
  const inserted = await realInsert.json();
  assert.equal(realInsert.status, 200, inserted.error);
  assert.equal(inserted.featureIds.length, 6);
  const again = await handleRequest(request("/insert", {
    method: "POST",
    headers,
    body: { libraryElementId: elementId, cabinetId, requestId: "once-1", target: { documentId: jobId, workspaceId: jobWorkspaceId, elementId: jobElementId } },
  }), deps);
  assert.equal(again.status, 409, "the same insert request only runs once");

  const save = await handleRequest(request("/save", {
    method: "POST",
    headers,
    body: {
      source: { documentId: jobId, workspaceId: jobWorkspaceId, elementId: jobElementId },
      cabinetId,
      targetElementId: elementId,
      name: "Sink base",
    },
  }), deps);
  const saved = await save.json();
  assert.equal(save.status, 200, saved.error);
  assert.equal(saved.ok, true);
  assert.equal(saved.category, "Kitchen Base");
  assert.equal(saved.featureIds.length, 6);
  assert.equal(saved.toolVersion.id, versionId);
});

test("insert refuses a stale or wrong pick before writing anything", async () => {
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
  const listed = await (await handleRequest(request("/library", { headers }), deps)).json();
  const cabinetId = listed.categories[0].cabinets[0].id;
  const before = posted;
  for (const [pick, words] of [["GONE", /not in this Part Studio any more/], ["MCPICK", /mate connector, not a point/]]) {
    const response = await handleRequest(request("/insert", {
      method: "POST",
      headers,
      body: { libraryElementId: elementId, cabinetId, room: "Kitchen", anchorSelectionId: pick, target: { documentId: jobId, workspaceId: jobWorkspaceId, elementId: jobElementId } },
    }), deps);
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.match(body.error, words);
  }
  assert.equal(posted, before, "nothing was posted");
});

test("a cabinet sketch that errors when posted stops the insert and parks what was added", async () => {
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
  const listed = await (await handleRequest(request("/library", { headers }), deps)).json();
  const cabinetId = listed.categories[0].cabinets[0].id;
  failPostAt = posted + 1;
  const before = posted;
  const response = await handleRequest(request("/insert", {
    method: "POST",
    headers,
    body: { libraryElementId: elementId, cabinetId, room: "Kitchen", anchorSelectionId: "JHO", target: { documentId: jobId, workspaceId: jobWorkspaceId, elementId: jobElementId } },
  }), deps);
  failPostAt = 0;
  const body = await response.json();
  assert.equal(response.status, 502);
  assert.match(body.error, /could not be placed on the picked point/);
  assert.equal(posted, before + 1, "nothing after the failed sketch was posted");
});

async function editorDeps() {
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
  return { deps, headers: { "x-outback-session": session, origin: "https://elitoutback.github.io" } };
}

test("update all moves every library tools reference to the newest version", async () => {
  newer = true; libraryLive = null; badOnNewer = null; updates = [];
  try {
    const { deps, headers } = await editorDeps();
    const preview = await (await handleRequest(request("/library/update-tools", { method: "POST", headers, body: { dryRun: true } }), deps)).json();
    assert.equal(preview.toolVersion.name, "Round 2");
    assert.equal(updates.length, 0, "preview writes nothing");
    assert.ok(preview.tabs[0].cabinets.every((row) => row.status === "would update"));
    const response = await handleRequest(request("/library/update-tools", { method: "POST", headers, body: {} }), deps);
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    assert.ok(updates.length >= 2, "one update per Feature Studio");
    for (const feature of libraryLive) {
      const text = JSON.stringify(feature);
      assert.ok(!text.includes(`v${versionId}`), `all tools refs moved, enum ones too (${feature.featureId})`);
    }
    const names = result.tabs[0].cabinets.map((row) => `${row.name}:${row.status}`);
    assert.ok(names.includes("Sink base:updated"), names.join());
    assert.ok(result.tabs[0].cabinets.every((row) => row.from.includes("Round 1") || !row.features));
    // second run: nothing left to do
    updates = [];
    const again = await (await handleRequest(request("/library/update-tools", { method: "POST", headers, body: {} }), deps)).json();
    assert.equal(updates.length, 0);
    assert.equal(again.tabs[0].changed, 0);
  } finally {
    newer = false; libraryLive = null; updates = [];
  }
});

test("a cabinet that errors on the newest tools is put back, the rest stay updated", async () => {
  newer = true; libraryLive = null; badOnNewer = "FdrawerA00000000_4"; updates = [];
  try {
    const { deps, headers } = await editorDeps();
    const result = await (await handleRequest(request("/library/update-tools", { method: "POST", headers, body: {} }), deps)).json();
    const sink = result.tabs[0].cabinets.find((row) => row.name === "Sink base");
    assert.equal(sink.status, "put back");
    assert.match(sink.errors.join(), /errored on Round 2/);
    const drawer = libraryLive.find((feature) => feature.featureId === "FdrawerA00000000_4");
    assert.ok(JSON.stringify(drawer).includes(`v${versionId}`), "drawer back on its old version");
    const shapeC = libraryLive.find((feature) => feature.featureId === "FshapeC000000000_5");
    assert.ok(JSON.stringify(shapeC).includes(`v${newerId}`), "other cabinet stays on the newest");
    assert.deepEqual(result.tabs[0].stillErroring, []);
  } finally {
    newer = false; libraryLive = null; badOnNewer = null; updates = [];
  }
});
