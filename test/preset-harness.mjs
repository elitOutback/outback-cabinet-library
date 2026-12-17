import { LIVE_OAUTH_REDIRECT } from "../supabase/functions/_shared/constants.mjs";
import { handleRequest } from "../supabase/functions/_shared/server.mjs";
import { createMemoryDb } from "./memory-db.mjs";

export const IDS = {
  tools: "52b729297d7bedfdf422e4c7",
  presets: "ffb2d7d79c6f1acfbfdcffac",
  presetsWs: "aaaaaaaaaaaaaaaaaaaaaaaa",
  sourceDoc: "bbbbbbbbbbbbbbbbbbbbbbbb",
  sourceWs: "cccccccccccccccccccccccc",
  sourceEl: "dddddddddddddddddddddddd",
  toolsVersion: "111111111111111111111111",
  toolsVersionNew: "222222222222222222222222",
  shapeTab: "fe69c4a464aa738d9c37f58f",
  sourceTab: "333333333333333333333333",
  frameTab: "999999999999999999999999",
  mv: "444444444444444444444444",
  packMv: "555555555555555555555555",
  versionId: "666666666666666666666666",
  packElement: "777777777777777777777777",
};

const PACK_IDS = [
  "777777777777777777777771",
  "777777777777777777777772",
  "777777777777777777777773",
];

export function defaultToolElements() {
  return [
    { id: "fe69c4a464aa738d9c37f58f", name: "Cabinet Case", microversionId: IDS.mv },
    { id: "c69226653dc3174e811b39ca", name: "Cabinet Openings", microversionId: IDS.mv },
    { id: "a9493b0fe94c196a7eb0623f", name: "Pocket Hole", microversionId: IDS.mv },
    { id: "94df0b0a588208923f6c4d36", name: "Cabinet Output", microversionId: IDS.mv },
    { id: "210a372760a051f9dfd28532", name: "RazorGage", microversionId: IDS.mv },
    { id: "fd07c7ef60e74e42eafdda62", name: "Case library", microversionId: IDS.mv },
    { id: "08c9d78d2c7f27cd02908d96", name: "Obstacle", microversionId: IDS.mv },
    { id: "345038e1e5f6d290c85a006a", name: "DXF origin", microversionId: IDS.mv },
  ];
}

export function toolNamespace(elementId = IDS.sourceTab) {
  return `d${IDS.tools}::v${IDS.toolsVersion}::e${elementId}::m${IDS.mv}`;
}

export function shapeFeature({ id = "Fshape_0", name = "Steps", cabinetName = "Steps", parameters = [], namespace = toolNamespace() } = {}) {
  return {
    featureId: id,
    name,
    featureType: "cabinetShape",
    namespace,
    parameters: [
      { parameterId: "cabinetName", btType: "BTMParameterString-149", value: cabinetName },
      { parameterId: "width", btType: "BTMParameterQuantity-147", expression: "36 in" },
      { parameterId: "depth", btType: "BTMParameterQuantity-147", expression: "24 in" },
      { parameterId: "height", btType: "BTMParameterQuantity-147", expression: "30 in" },
      { parameterId: "cabinetType", btType: "BTMParameterEnum-145", enumName: "Cabinet type", value: "BASE" },
      ...parameters,
    ],
  };
}

export function env(values) {
  return (name) => values[name];
}

export async function shopSession(extra = {}) {
  const db = extra.db || createMemoryDb();
  const state = {
    calls: [],
    bodies: [],
    features: extra.features || { features: [], featureStates: {}, sourceMicroversion: "999999999999999999999999" },
    versions: extra.versions || [{ id: IDS.toolsVersion, name: "Tools Main", createdAt: "2026-12-08T00:00:00Z" }],
    toolsElements: extra.toolsElements || defaultToolElements(),
    insertStatus: extra.insertStatus || "INFO",
    why: extra.why || "Job Settings is missing",
    failVersion: extra.failVersion || false,
    failWrite: extra.failWrite || false,
    featureSpecs: extra.featureSpecs || null,
    packIds: [IDS.packElement, ...PACK_IDS],
    created: [],
    versionN: 0,
  };
  const deps = {
    env: env({
      ONSHAPE_CLIENT_ID: "client",
      ONSHAPE_CLIENT_SECRET: "secret",
      TOKEN_ENCRYPTION_KEY: "encryption-secret",
      KEEPALIVE_TOKEN: "ping",
      SAVE_ALLOWLIST: extra.allow === false ? "" : "shop@outback.example",
      PRESETS_WORKSPACE_ID: IDS.presetsWs,
      ...extra.env,
    }),
    db,
    allowUnverifiedCore: extra.allowUnverifiedCore !== false,
    fetch: mockFetch(state),
    apiCalls: [],
  };
  if (!extra.coldBoxes) {
    // the box list of the test tools versions is already cached (the real current tools version is in preset_tables.json)
    for (const versionId of [IDS.toolsVersion, IDS.toolsVersionNew]) {
      for (const element of state.toolsElements) {
        await db.cachePut(`tool-boxes:${IDS.tools}:${versionId}:${element.id}`, versionId, { boxes: {} });
      }
    }
  }
  const start = await handleRequest(request(
    `/oauth/start?return_to=${encodeURIComponent("https://elitoutback.github.io/outback-cabinet-library/")}&server=https://cad.onshape.com`,
  ), deps);
  const started = await start.json();
  const oauthState = new URL(started.authorizeUrl).searchParams.get("state");
  const exchange = await handleRequest(request("/oauth/exchange", {
    method: "POST",
    headers: { origin: "https://elitoutback.github.io" },
    body: { code: "auth-code", state: oauthState },
  }), deps);
  const signed = await exchange.json();
  return { deps, db, state, token: signed.sessionToken, user: signed.user };
}

export function request(path, { method = "GET", headers = {}, body, token } = {}) {
  const all = { ...headers };
  if (token) all["x-outback-session"] = token;
  return new Request(`https://project.supabase.co/functions/v1/api${path}`, {
    method,
    headers: all,
    body: body == null ? undefined : JSON.stringify(body),
  });
}

export async function call(session, path, { method = "POST", body } = {}) {
  session.deps.apiCalls = [];
  const response = await handleRequest(request(path, { method, body, token: session.token, headers: { origin: "https://elitoutback.github.io" } }), session.deps);
  const payload = await response.json();
  return { status: response.status, payload, calls: session.deps.apiCalls.map((item) => ({ ...item })) };
}

export function sourceBody(cabinetIds, extra = {}) {
  return {
    source: { documentId: IDS.sourceDoc, workspaceId: IDS.sourceWs, elementId: IDS.sourceEl },
    cabinetIds,
    names: extra.names || {},
    category: extra.category || "Kitchen",
    folderPath: extra.folderPath || ["Trailer"],
    ...extra,
  };
}

export async function warmTools(db, { versionId = IDS.toolsVersion, elements } = {}) {
  await db.cachePut(`versions:${IDS.tools}`, "list", {
    list: [{ id: versionId, name: "Tools Main", createdAt: "2026-12-08T00:00:00Z" }],
  });
  await db.cachePut(`version-elements:${IDS.tools}:${versionId}`, versionId, {
    elements: elements || defaultToolElements(),
  });
}

export async function seedPack(db, { count = 0, toolsVersionId = IDS.toolsVersion, elementId = IDS.packElement } = {}) {
  return db.packUpdate({
    document_id: IDS.presets,
    workspace_id: IDS.presetsWs,
    element_id: elementId,
    tools_document_id: IDS.tools,
    tools_version_id: toolsVersionId,
    std_version: 3132,
    preset_count: count,
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function mockFetch(state) {
  return async (url, options = {}) => {
    const href = String(url);
    if (href === "https://oauth.onshape.com/oauth/token") {
      const body = String(options.body || "");
      if (body.includes("grant_type=refresh_token")) return jsonResponse({ access_token: "refreshed", refresh_token: "refresh-2", expires_in: 3600 });
      if (!body.includes(encodeURIComponent(LIVE_OAUTH_REDIRECT))) return jsonResponse({ message: "redirect" }, 500);
      return jsonResponse({ access_token: "access", refresh_token: "refresh-1", expires_in: 3600 });
    }
    if (href === "https://cad.onshape.com/api/users/sessioninfo") {
      return jsonResponse({ id: "user-1", email: "shop@outback.example", name: "Shop User" });
    }
    const target = new URL(href);
    const method = options.method || "GET";
    const path = `${target.pathname}${target.search}`;
    let body = null;
    if (options.body && String(options.headers?.["content-type"] || "").includes("json")) {
      body = JSON.parse(options.body);
    } else if (options.body && path.includes("/api/")) {
      try { body = JSON.parse(options.body); } catch { body = null; }
    }
    state.calls.push({ method, path });
    state.bodies.push(body);
    if (path.includes("/partstudios/") && path.includes("/features?") && method === "GET") return jsonResponse(state.features);
    if (path.endsWith("/versions") && method === "GET") return jsonResponse(state.versions);
    if (path.endsWith("/versions") && method === "POST") {
      if (state.failVersion) return jsonResponse({ message: "could not version" }, 500);
      const suffix = state.versionN.toString(16).padStart(2, "0");
      state.versionN += 1;
      return jsonResponse({ id: `6666666666666666666666${suffix}`, name: "Presets", microversion: "aaaaaaaaaaaaaaaaaaaaaaad" });
    }
    const elements = path.match(/\/v\/([0-9a-f]{24})\/elements$/i);
    if (elements && method === "GET") {
      const versionId = elements[1];
      if (versionId === IDS.toolsVersion || versionId === IDS.toolsVersionNew) return jsonResponse(state.toolsElements);
      const ids = [IDS.packElement, ...state.created];
      return jsonResponse(ids.map((id) => ({ id, name: "Presets pack", microversionId: IDS.packMv, elementType: "FEATURESTUDIO" })));
    }
    if (path.endsWith("/featurespecs") && method === "GET") {
      state.specReads = (state.specReads || 0) + 1;
      return jsonResponse(state.featureSpecs || { featureSpecs: [] });
    }
    if (path.includes("/featurestudios/") && method === "POST" && !path.includes("/e/")) {
      const id = state.packIds[state.created.length + 1] || IDS.packElement;
      state.created.push(id);
      return jsonResponse({ id });
    }
    if (path.includes("/featurestudios/") && method === "POST") {
      if (state.failWrite) return jsonResponse({ message: "skew" }, 500);
      state.lastWrite = body;
      return jsonResponse({ sourceMicroversion: "bbbbbbbbbbbbbbbbbbbbbbbc" });
    }
    if (path.endsWith("/features") && method === "POST") {
      state.lastInsert = body;
      return jsonResponse({
        featureState: { featureStatus: state.insertStatus },
        feature: { featureId: "Finserted_1", featureState: { featureStatus: state.insertStatus } },
      });
    }
    if (path.includes("/featurescript") && method === "POST") {
      return jsonResponse({ result: { btType: "BTFSValueString", value: state.why } });
    }
    return jsonResponse({ message: `unexpected ${method} ${path}` }, 500);
  };
}
