import { DEFAULT_API_VERSION, DEFAULT_LIBRARY_DOCUMENT_ID, DEFAULT_TOOLS_DOCUMENT_ID, LIVE_OAUTH_REDIRECT, PAGES_ORIGIN, TEST_OAUTH_REDIRECT } from "./constants.mjs";
import { assertSaveTarget, isApproved, parseAllowlistEnv } from "./access.mjs";
import { cacheIsFresh, thumbnailIsFresh } from "./cache-policy.mjs";
import { decryptString, encryptString, randomToken, sha256Hex } from "./crypto-box.mjs";
import { createDb } from "./db.mjs";
import { featureCall, groupCabinets, planInsert, planSave, remapFeatureRefs, roomNamesOf } from "./feature-copy.mjs";
import { translateSketchGeometry } from "./sketch-placement.mjs";
import { collectNamespaces, externalNs, localNs, parseNs } from "./namespaces.mjs";
import { referenceUpdates, retargetNs, retargetPlan } from "./tools-version.mjs";
import { listOverrides, specIndex, trimSpecs } from "./overrides.mjs";
import {
  microversionOf,
  parseSessionProfile,
  workspaceIdOf,
} from "./fs-parse.mjs";
import { connectorFrameScript, connectorInSketch, FRONT_CENTER_NAME, frontCenterCheckScript, frontCenterFix, frontTurnOf, matchPicksScript, namedConnectorFeature, namedConnectorsOf, withFrontTurn } from "./connectors.mjs";
import {
  assemblyInstance,
  buildCallCount,
  bulkMetadataBody,
  cabinetsFromScans,
  DEFAULT_CUSTOM_PROPERTY_IDS,
  drawingCreateBody,
  insertedPaths,
  instancesBody,
  JOB_ASSEMBLY_NAME,
  limitFor,
  jobScanScript,
  mateFeature,
  NAME_PROPERTY_ID,
  parseScan,
  partInstance,
  tabName,
  templatesFrom,
  titleMetadataBody,
  unitsFromConnectors,
} from "./assembly-plan.mjs";
import { isSketchFeature, mainFaceEdge, isCabinetRoot } from "./cabinet-graph.mjs";
import { buildLibraryPayload, findCabinet, findCategory, publicJob, publicLibrary } from "./library-view.mjs";
import {
  OAUTH_TOKEN,
  accessExpiryDate,
  apiVersion,
  assertOnshapeOrigin,
  authorizationCodeBody,
  buildAuthorizeUrl,
  documentPath,
  isOnshapeId,
  refreshTokenBody,
} from "./onshape-url.mjs";

const STATE_TTL_MS = 10 * 60 * 1000;

export class HttpError extends Error {
  constructor(status, message, extra = undefined) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...cors },
  });
}

function allowedOrigin(request, env) {
  const origin = request.headers.get("origin") || "";
  const extras = String(env("EXTRA_ORIGINS") || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const allowed = new Set([PAGES_ORIGIN, "http://localhost:4173", "http://127.0.0.1:4173", ...extras]);
  if (allowed.has(origin)) return origin;
  return PAGES_ORIGIN;
}

function corsHeaders(request, env) {
  return {
    "access-control-allow-origin": allowedOrigin(request, env),
    "access-control-allow-headers": "authorization, apikey, content-type, x-outback-session, x-outback-channel, x-keep-alive-token",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    vary: "origin",
  };
}

function routeOf(request) {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const apiAt = parts.lastIndexOf("api");
  const rest = apiAt >= 0 ? parts.slice(apiAt + 1) : parts;
  return `/${rest.join("/")}` || "/";
}

function channelOf(request) {
  const referer = request.headers.get("referer") || "";
  if (referer.includes("/outback-cabinet-library/test/")) return "test";
  return request.headers.get("x-outback-channel") === "test" ? "test" : "live";
}

function redirectUriFor(request) {
  return channelOf(request) === "test" ? TEST_OAUTH_REDIRECT : LIVE_OAUTH_REDIRECT;
}

function allowedReturnTo(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.origin === PAGES_ORIGIN && url.pathname.startsWith("/outback-cabinet-library/")) return true;
  if ((url.origin === "http://localhost:4173" || url.origin === "http://127.0.0.1:4173") && url.pathname.startsWith("/")) {
    return true;
  }
  return false;
}

function libraryDocumentId(deps, requested) {
  if (typeof requested === "string" && isOnshapeId(requested)) return requested;
  return deps.env("LIBRARY_DOCUMENT_ID") || DEFAULT_LIBRARY_DOCUMENT_ID;
}

function toolsDocumentId(deps) {
  return deps.env("TOOLS_DOCUMENT_ID") || DEFAULT_TOOLS_DOCUMENT_ID;
}

async function readJson(request) {
  const text = await request.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Request body is not JSON.");
  }
}

function dbOf(deps) {
  if (deps.db) return deps.db;
  const url = deps.env("SUPABASE_URL");
  const serviceKey = deps.env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    throw new HttpError(500, "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set on the function.");
  }
  return createDb({ url, serviceKey, fetchImpl: deps.fetch });
}

async function requireSession(request, deps) {
  const token = request.headers.get("x-outback-session") || "";
  if (!token) throw new HttpError(401, "Sign in with Onshape first.");
  const row = await dbOf(deps).sessionByHash(await sha256Hex(token));
  if (!row) throw new HttpError(401, "Sign-in was not found. Sign in again.");
  const secret = deps.env("TOKEN_ENCRYPTION_KEY");
  if (!secret) throw new HttpError(500, "TOKEN_ENCRYPTION_KEY is not set.");
  const session = {
    id: row.id,
    onshapeUserId: row.onshape_user_id,
    email: row.email,
    name: row.name,
    server: row.server,
    accessToken: await decryptString(secret, row.access_token_enc),
    refreshToken: row.refresh_token_enc ? await decryptString(secret, row.refresh_token_enc) : null,
    accessExpiresAt: row.access_expires_at,
  };
  return maybeRefresh(session, deps);
}

async function maybeRefresh(session, deps) {
  const expires = Date.parse(session.accessExpiresAt || 0);
  if (Number.isFinite(expires) && expires - Date.now() > 2 * 60 * 1000) return session;
  return refreshSession(session, deps);
}

async function refreshSession(session, deps) {
  if (!session.refreshToken) throw new HttpError(401, "Sign in again. This session has no refresh token.");
  const body = refreshTokenBody({
    refreshToken: session.refreshToken,
    clientId: requiredEnv(deps, "ONSHAPE_CLIENT_ID"),
    clientSecret: requiredEnv(deps, "ONSHAPE_CLIENT_SECRET"),
  });
  const response = await deps.fetch(OAUTH_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    await dbOf(deps).deleteSession(session.id);
    throw new HttpError(401, "Onshape sign-in expired. Sign in again.");
  }
  const secret = requiredEnv(deps, "TOKEN_ENCRYPTION_KEY");
  const accessExpiresAt = accessExpiryDate(payload).toISOString();
  const refreshToken = payload.refresh_token || session.refreshToken;
  await dbOf(deps).updateSession(session.id, {
    access_token_enc: await encryptString(secret, payload.access_token),
    refresh_token_enc: await encryptString(secret, refreshToken),
    access_expires_at: accessExpiresAt,
    updated_at: new Date().toISOString(),
  });
  return { ...session, accessToken: payload.access_token, refreshToken, accessExpiresAt };
}

function requiredEnv(deps, name) {
  const value = deps.env(name);
  if (!value) throw new HttpError(500, `${name} is not set.`);
  return value;
}

async function approved(session, deps) {
  const rows = await dbOf(deps).allowlist();
  return isApproved(session, rows, parseAllowlistEnv(deps.env("SAVE_ALLOWLIST")));
}

async function onshape(session, deps, path, { method = "GET", body, accept } = {}, refreshed = false) {
  const origin = assertOnshapeOrigin(session.server);
  const url = path.startsWith("https://") ? path : `${origin}${path}`;
  const target = new URL(url);
  assertOnshapeOrigin(target.origin);
  const headers = {
    authorization: `Bearer ${session.accessToken}`,
    accept: accept || "application/json;charset=UTF-8; qs=0.09",
  };
  if (body != null) headers["content-type"] = "application/json;charset=UTF-8; qs=0.09";
  if (Array.isArray(deps.apiCalls)) {
    deps.apiCalls.push({ method, path: `${target.pathname}${target.search}` });
  }
  const response = await deps.fetch(url, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  if (response.status === 401 && !refreshed) {
    const next = await refreshSession(session, deps);
    Object.assign(session, next);
    return onshape(session, deps, path, { method, body, accept }, true);
  }
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get("location");
    if (!location) throw new HttpError(502, "Onshape redirected without a location.");
    const nextUrl = new URL(location, url);
    assertOnshapeOrigin(nextUrl.origin);
    return onshape(session, deps, nextUrl.toString(), { method, body, accept }, refreshed);
  }
  return response;
}

async function onshapeJson(session, deps, path, options) {
  const response = await onshape(session, deps, path, options);
  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text.slice(0, 500) };
    }
  }
  if (!response.ok) {
    const message = payload?.message || payload?.error || payload?.raw || response.statusText;
    throw new HttpError(502, `Onshape returned ${response.status}: ${String(message).slice(0, 400)}`);
  }
  return payload;
}

function version(deps) {
  return apiVersion(deps.env("ONSHAPE_API_VERSION") || DEFAULT_API_VERSION);
}

// r3: cabinets now carry viewMatrix and tabs their composite parts, so libraries cached by older code are rebuilt once.
function cacheKey(documentId, workspaceId) {
  return `library:r3:${documentId}:${workspaceId}`;
}

/**
 * Fewer calls (Eli, Nov 30: "we have to have less api calls as a standard"): things that
 * rarely change are kept in the cache table for a while and only read again when stale or
 * when the panel's Refresh is pressed. ttl in minutes can be changed with env vars.
 */
function ttlMs(deps, name, minutes) {
  const value = Number(deps.env(name));
  return (Number.isFinite(value) && value >= 0 ? value : minutes) * 60 * 1000;
}

async function cached(deps, key, maxAgeMs, load, { fresh = false } = {}) {
  const db = dbOf(deps);
  const row = fresh ? null : await db.cacheGet(key);
  if (row?.payload && "value" in row.payload && row.updated_at && Date.now() - Date.parse(row.updated_at) < maxAgeMs) {
    return row.payload.value;
  }
  const value = await load();
  await db.cachePut(key, "ttl", { value });
  return value;
}

async function resolveWorkspace(session, deps, documentId) {
  const configured = deps.env("LIBRARY_WORKSPACE_ID");
  if (configured && documentId === libraryDocumentId(deps)) return configured;
  // A document's Main workspace id does not change: kept for a month.
  return cached(deps, `workspace:${documentId}`, 30 * 24 * 60 * 60 * 1000, async () => {
    const payload = await onshapeJson(
      session,
      deps,
      documentPath(session.server, version(deps), `/documents/d/${documentId}/workspaces`),
    );
    const id = workspaceIdOf(payload);
    if (!id) throw new HttpError(502, "Onshape did not return a workspace id for the library document.");
    return id;
  });
}

async function currentMicroversion(session, deps, documentId, workspaceId) {
  const payload = await onshapeJson(
    session,
    deps,
    documentPath(session.server, version(deps), `/documents/d/${documentId}/w/${workspaceId}/currentmicroversion`),
  );
  const id = microversionOf(payload);
  if (!id) throw new HttpError(502, "Onshape did not return a microversion id. The field name is unverified; see docs/ASSUMPTIONS.md.");
  return id;
}

async function loadLibrary(session, deps, { refresh = false, documentId: requested } = {}) {
  const documentId = libraryDocumentId(deps, requested);
  if (!isOnshapeId(documentId)) throw new HttpError(500, "LIBRARY_DOCUMENT_ID is not a 24-character Onshape id.");
  const workspaceId = await resolveWorkspace(session, deps, documentId);
  const key = cacheKey(documentId, workspaceId);
  const db = dbOf(deps);
  const saved = await db.cacheGet(key);
  // Trust the saved library for a while without asking Onshape (0 calls). Save clears it,
  // Refresh skips it, and after LIBRARY_TRUST_MINUTES one microversion check (1 call) renews it.
  const trustMs = ttlMs(deps, "LIBRARY_TRUST_MINUTES", 30);
  const checkedAt = Date.parse(saved?.payload?.checkedAt || saved?.updated_at || 0);
  if (!refresh && saved?.payload?.categories && Date.now() - checkedAt < trustMs) {
    return { ...saved.payload, documentId, workspaceId, microversion: saved.microversion, fromCache: true };
  }
  const microversion = await currentMicroversion(session, deps, documentId, workspaceId);
  if (!refresh && cacheIsFresh(saved, microversion)) {
    await db.cachePut(key, microversion, { ...saved.payload, checkedAt: new Date().toISOString() });
    return { ...saved.payload, documentId, workspaceId, microversion, fromCache: true };
  }
  // /contents gives the tabs and the tab folders in one call; older servers only have /elements.
  let list = [];
  let folders = null;
  try {
    const contents = await onshapeJson(
      session,
      deps,
      documentPath(session.server, version(deps), `/documents/d/${documentId}/w/${workspaceId}/contents`),
    );
    list = Array.isArray(contents?.elements) ? contents.elements : [];
    folders = contents?.folders || null;
  } catch {
    list = [];
  }
  if (!list.length) {
    const elements = await onshapeJson(
      session,
      deps,
      documentPath(session.server, version(deps), `/documents/d/${documentId}/w/${workspaceId}/elements`),
    );
    list = Array.isArray(elements) ? elements : [];
  }
  const featuresByElementId = {};
  for (const element of list) {
    const type = String(element.elementType || element.type || "").toUpperCase();
    if (type !== "PARTSTUDIO") continue;
    const elementId = element.id || element.elementId;
    const featuresPayload = await onshapeJson(session, deps, featuresPath(session, deps, documentId, workspaceId, elementId));
    featuresByElementId[elementId] = featuresPayload?.features || [];
  }
  const built = buildLibraryPayload({ elements: list, featuresByElementId, folders });
  const payload = { ...built, documentId, workspaceId, microversion, checkedAt: new Date().toISOString() };
  await db.cachePut(key, microversion, payload);
  return { ...payload, fromCache: false };
}

const VERSION_LIST_TTL_MINUTES = 60;

function featuresPath(session, deps, documentId, workspaceId, elementId) {
  return documentPath(
    session.server,
    version(deps),
    `/partstudios/d/${documentId}/w/${workspaceId}/e/${elementId}/features?rollbackBarIndex=-1&includeGeometryIds=false&noSketchGeometry=false`,
  );
}

/** Versions of a document, newest first (cached for a few minutes). */
async function documentVersions(session, deps, documentId, { fresh = false } = {}) {
  const db = dbOf(deps);
  const key = `versions:${documentId}`;
  const cached = fresh ? null : await db.cacheGet(key);
  if (cached?.payload?.list && cached.updated_at && Date.now() - Date.parse(cached.updated_at) < ttlMs(deps, "VERSION_LIST_TTL_MINUTES", VERSION_LIST_TTL_MINUTES)) {
    return cached.payload.list;
  }
  const payload = await onshapeJson(session, deps, documentPath(session.server, version(deps), `/documents/d/${documentId}/versions`));
  const raw = Array.isArray(payload) ? payload : payload?.items || [];
  const list = raw
    .map((row) => ({ id: row.id, name: row.name || "", createdAt: row.createdAt || null }))
    .filter((row) => isOnshapeId(row.id || ""))
    .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  await db.cachePut(key, "list", { list });
  return list;
}

/** elementId -> microversionId at a version (versions never change, so this is cached for good). */
async function versionElements(session, deps, documentId, versionId) {
  const db = dbOf(deps);
  const key = `version-elements:${documentId}:${versionId}`;
  const cached = await db.cacheGet(key);
  if (cached?.payload?.elements) return new Map(Object.entries(cached.payload.elements));
  const payload = await onshapeJson(session, deps, documentPath(session.server, version(deps), `/documents/d/${documentId}/v/${versionId}/elements`));
  const elements = {};
  for (const row of Array.isArray(payload) ? payload : []) if (row.id && row.microversionId) elements[row.id] = row.microversionId;
  await db.cachePut(key, versionId, { elements });
  return new Map(Object.entries(elements));
}

async function workspaceElements(session, deps, documentId, workspaceId, { fresh = false } = {}) {
  // Only used to point a cabinet at Feature Studios in the job document itself (test doc).
  const rows = await cached(deps, `elements:${documentId}:${workspaceId}`, ttlMs(deps, "JOB_INFO_TTL_MINUTES", 30), async () => {
    const payload = await onshapeJson(session, deps, documentPath(session.server, version(deps), `/documents/d/${documentId}/w/${workspaceId}/elements`));
    return (Array.isArray(payload) ? payload : []).filter((row) => row.id).map((row) => [row.id, row.microversionId || null]);
  }, { fresh });
  return new Map(rows);
}

/**
 * What an insert needs from the job Part Studio: just its Job Settings feature id.
 * Kept JOB_INFO_TTL_MINUTES (30) when found; a Part Studio without one is asked again
 * after 5 minutes, so adding Job Settings is picked up soon. Refresh reads it now.
 */
async function jobInfo(session, deps, target, { fresh = false } = {}) {
  const key = `job:${target.documentId}:${target.workspaceId}:${target.elementId}`;
  const db = dbOf(deps);
  const row = fresh ? null : await db.cacheGet(key);
  const value = row?.payload?.value;
  if (value && row.updated_at) {
    const age = Date.now() - Date.parse(row.updated_at);
    const limit = value.jobSettingsFeatureId ? ttlMs(deps, "JOB_INFO_TTL_MINUTES", 30) : 5 * 60 * 1000;
    if (age < limit) return { ...value, fromCache: true };
  }
  const features = await onshapeJson(session, deps, featuresPath(session, deps, target.documentId, target.workspaceId, target.elementId));
  const grouped = groupCabinets(features?.features || []);
  const settings = (features?.features || []).find((feature) => feature.featureId === grouped.jobSettingsFeatureId) || null;
  const info = {
    jobSettingsFeatureId: grouped.jobSettingsFeatureId || null,
    cabinets: grouped.cabinets.length,
    // Kept so "As its own tab" can give the copied tab this job's settings in the same call.
    jobSettings: settings
      ? { featureType: settings.featureType, namespace: settings.namespace, parameters: stripNodeIds(settings.parameters || []) }
      : null,
  };
  await db.cachePut(key, "ttl", { value: info });
  return { ...info, fromCache: false };
}

/**
 * "Update all to latest tools": every feature in every CABINET LIBRARY tab that points at an older
 * version of the tools document is re-pointed at the newest version, one feature at a time. Then
 * each tab is checked: a cabinet with a feature that errors now (and did not before) is put back the
 * way it was, so one bad cabinet doesn't break the rest. Nothing is deleted.
 */
async function updateLibraryTools(session, deps, { dryRun = false } = {}) {
  const library = await loadLibrary(session, deps, { refresh: true });
  const toolsDoc = toolsDocumentId(deps);
  const latest = await latestTools(session, deps, { fresh: true });
  if (!latest) throw new HttpError(409, "The cabinet tools document has no saved version yet.");
  const versions = await documentVersions(session, deps, toolsDoc);
  const versionName = (id) => versions.find((row) => row.id === id)?.name || `version ${String(id).slice(0, 6)}`;
  const tabs = [];
  let changedAny = false;
  for (const category of library.categories) {
    const where = { documentId: library.documentId, workspaceId: library.workspaceId, elementId: category.elementId };
    const path = featuresPath(session, deps, where.documentId, where.workspaceId, where.elementId);
    const before = await onshapeJson(session, deps, path);
    const features = before?.features || [];
    const plan = retargetPlan(features, toolsDoc, latest);
    const grouped = groupCabinets(features);
    const ownerOf = (featureId) => {
      const cabinet = grouped.cabinets.find((item) => item.features.some((feature) => feature.featureId === featureId));
      if (cabinet) return cabinet.name;
      const feature = features.find((item) => item.featureId === featureId);
      return feature?.name?.replace(/^#cabLabel\s*/, "") || "Other feature";
    };
    const rows = new Map();
    const rowFor = (name) => {
      if (!rows.has(name)) rows.set(name, { name, features: 0, from: new Set(), status: "updated", errors: [], kept: [] });
      return rows.get(name);
    };
    for (const change of plan) {
      const row = rowFor(ownerOf(change.feature.featureId));
      if (change.missing) row.kept.push(change.feature.name || change.feature.featureId);
      else {
        row.features += 1;
        change.fromVersions.forEach((id) => row.from.add(versionName(id)));
      }
    }
    const todo = plan.filter((change) => !change.missing);
    const tab = { tab: category.name, elementId: category.elementId, changed: todo.length, cabinets: [] };
    if (!dryRun && todo.length) {
      changedAny = true;
      const statusBefore = statesOf(before);
      const ok = await postReferenceUpdates(session, deps, where, referenceUpdates(todo, toolsDoc, latest.id, "forward"));
      let afterPayload = await onshapeJson(session, deps, path);
      let after = statesOf(afterPayload);
      // Each changed feature should now point at the newest version.
      const stillOld = (payload) => {
        const now = new Map((payload?.features || []).map((feature) => [feature.featureId, feature]));
        return todo.filter((change) => retargetPlan([now.get(change.feature.featureId)].filter(Boolean), toolsDoc, latest).some((row) => !row.missing));
      };
      for (const change of stillOld(afterPayload)) {
        const row = rowFor(ownerOf(change.feature.featureId));
        row.errors.push(`${(change.feature.name || "").replace(/^#cabLabel\s*/, "")} did not move to ${latest.name}${ok ? "" : " (Onshape refused the update)"}`);
        row.status = "partly updated";
      }
      // Features that error now and didn't before, by cabinet: put those cabinets back.
      const broken = (states) => features.filter((feature) => states[feature.featureId] === "ERROR" && statusBefore[feature.featureId] !== "ERROR");
      const brokenOwners = new Set(broken(after).map((feature) => ownerOf(feature.featureId)));
      if (brokenOwners.size) {
        for (const name of brokenOwners) {
          rowFor(name).errors.push(...broken(after).filter((feature) => ownerOf(feature.featureId) === name).map((feature) => `${(feature.name || "").replace(/^#cabLabel\s*/, "")} errored on ${latest.name}`));
        }
        const back = todo.filter((change) => brokenOwners.has(ownerOf(change.feature.featureId)));
        await postReferenceUpdates(session, deps, where, referenceUpdates(back, toolsDoc, latest.id, "back"));
        for (const name of brokenOwners) if (rowFor(name).features) rowFor(name).status = "put back";
        afterPayload = await onshapeJson(session, deps, path);
        after = statesOf(afterPayload);
        if (broken(after).length) {
          // Still broken (a shared feature like Job Settings): put the whole tab back.
          await postReferenceUpdates(session, deps, where, referenceUpdates(todo, toolsDoc, latest.id, "back"));
          for (const row of rows.values()) if (row.features) row.status = "put back";
          tab.note = `Some features still errored on ${latest.name}, so this whole tab was put back the way it was.`;
          after = statesOf(await onshapeJson(session, deps, path));
        }
      }
      tab.stillErroring = broken(after).map((feature) => (feature.name || "").replace(/^#cabLabel\s*/, ""));
    }
    for (const row of rows.values()) {
      tab.cabinets.push({ ...row, from: [...row.from], status: dryRun ? "would update" : row.features ? row.status : "kept" });
    }
    tabs.push(tab);
  }
  if (changedAny) await dbOf(deps).cacheDelete(cacheKey(library.documentId, library.workspaceId));
  return { ok: true, dryRun, toolVersion: { id: latest.id, name: latest.name }, tabs };
}

function statesOf(payload) {
  const out = {};
  const states = payload?.featureStates || {};
  if (Array.isArray(states)) for (const row of states) out[row.key] = row.value?.featureStatus;
  else for (const [id, value] of Object.entries(states)) out[id] = value?.featureStatus;
  return out;
}

async function postReferenceUpdates(session, deps, where, body) {
  if (!body.referenceUpdates.length) return true;
  const path = documentPath(
    session.server,
    version(deps),
    `/elements/d/${where.documentId}/w/${where.workspaceId}/e/${where.elementId}/updatereferences`,
  );
  const response = await onshape(session, deps, path, { method: "POST", body });
  await response.text().catch(() => "");
  return response.ok;
}

/**
 * Newest named version of the cabinet tools document, with its Feature Studio microversions:
 * { id, name, createdAt, elements: Map }. The version list is cached for a few minutes, so new
 * versions are picked up without a lookup on every insert. Null when the tools doc has none.
 */
async function latestTools(session, deps, { fresh = false } = {}) {
  const toolsDoc = toolsDocumentId(deps);
  const row = (await documentVersions(session, deps, toolsDoc, { fresh })).find((item) => item.name) || null;
  if (!row) return null;
  return { ...row, elements: await versionElements(session, deps, toolsDoc, row.id) };
}

/**
 * Save: a library copy must point at a version of the document that owns the tools.
 * Local "e..::m.." namespaces (the job doc has its own Feature Studios, like the test doc) become
 * "d<doc>::v<version>::e<element>::m<element microversion at that version>". The newest version
 * whose Feature Studios match the job's is used; if the tools changed after the last version, the
 * newest version is used and the reply says so.
 */
async function saveNamespaceMap(session, deps, source, namespaces) {
  const all = [...namespaces];
  const locals = all.map(parseNs).filter((ns) => ns?.kind === "local");
  const toolsDoc = toolsDocumentId(deps);
  const warnings = [];
  const map = new Map();
  const toolsRefs = all.filter((ns) => parseNs(ns)?.kind === "external" && parseNs(ns).documentId === toolsDoc);
  const savingFromTools = source.documentId === toolsDoc && locals.length;
  let latest = null;
  if (toolsRefs.length || savingFromTools) latest = await latestTools(session, deps);
  // References to another version of the tools: the library copy uses the newest tools.
  for (const ns of toolsRefs) {
    const next = retargetNs(ns, toolsDoc, latest);
    if (next === null) warnings.push("A cabinet tool is not in the newest tools version, so the library copy keeps the version the job used.");
    else map.set(ns, next);
  }
  if (!locals.length) return { map, warnings, version: toolsRefs.length ? latest : null };
  if (savingFromTools) {
    // Saving from the tools document itself: its own Feature Studios become the newest version.
    if (!latest) {
      throw new HttpError(409, "The cabinet tools document has no saved version. Save a version of it (Onshape: Versions and history, Create version), then save the cabinet again.");
    }
    const missing = locals.filter((ns) => !latest.elements.has(ns.elementId));
    if (missing.length) {
      throw new HttpError(409, `The newest tools version "${latest.name}" does not have every cabinet tool this cabinet uses. Save a new version of the tools document, then save again.`);
    }
    if (!locals.every((ns) => /^0+$/.test(ns.microversionId) || latest.elements.get(ns.elementId) === ns.microversionId)) {
      warnings.push(`The cabinet tools were changed after version "${latest.name}". The library copy uses "${latest.name}". Save a new tools version to pick up the newer changes.`);
    }
    for (const ns of locals) map.set(localNs(ns.elementId, ns.microversionId), externalNs(toolsDoc, latest.id, ns.elementId, latest.elements.get(ns.elementId)));
    return { map, warnings, version: latest };
  }
  // A job document with its own Feature Studios (not the tools doc): use its newest matching version.
  const versions = await documentVersions(session, deps, source.documentId);
  if (!versions.length) {
    throw new HttpError(409, "This document has its own cabinet tools but no saved version. Save a version of it (Onshape: Versions and history, Create version), then save the cabinet again.");
  }
  let chosen = null;
  for (const row of versions.slice(0, 8)) {
    const elements = await versionElements(session, deps, source.documentId, row.id);
    if (locals.every((ns) => /^0+$/.test(ns.microversionId) ? elements.has(ns.elementId) : elements.get(ns.elementId) === ns.microversionId)) {
      chosen = { row, elements, exact: true };
      break;
    }
    if (!chosen && locals.every((ns) => elements.has(ns.elementId))) chosen = { row, elements, exact: false };
  }
  if (!chosen) {
    throw new HttpError(409, "None of the last versions of this document has these cabinet tools. Save a version, then save the cabinet again.");
  }
  if (!chosen.exact) {
    warnings.push(`The cabinet tools changed after version "${chosen.row.name}". The library copy uses that version. Save a new version first if the cabinet needs the newer tools.`);
  }
  for (const ns of locals) {
    map.set(localNs(ns.elementId, ns.microversionId), externalNs(source.documentId, chosen.row.id, ns.elementId, chosen.elements.get(ns.elementId)));
  }
  return { map, warnings, version: chosen.row };
}

/**
 * Insert: tools from the tools document move to its newest version (RETARGET_TOOLS=false keeps
 * the version the cabinet was saved with). Inserting into the document that owns the tools uses
 * its own Feature Studios ("e..::m.."), the way Eli's own features there do.
 */
async function insertNamespaceMap(session, deps, target, namespaces) {
  const map = new Map();
  const warnings = [];
  const externals = [...namespaces].map((ns) => ({ ns, parsed: parseNs(ns) })).filter((row) => row.parsed?.kind === "external");
  if (!externals.length) return { map, warnings, toolVersion: null };
  let targetElements = null;
  let latest = null;
  const toolsDoc = toolsDocumentId(deps);
  const retarget = deps.env("RETARGET_TOOLS") !== "false";
  for (const { ns, parsed } of externals) {
    if (parsed.documentId === target.documentId) {
      if (!targetElements) targetElements = await workspaceElements(session, deps, target.documentId, target.workspaceId);
      const mv = targetElements.get(parsed.elementId);
      if (mv) {
        map.set(ns, localNs(parsed.elementId, mv));
        continue;
      }
    }
    if (retarget && parsed.documentId === toolsDoc) {
      if (!latest) latest = await latestTools(session, deps);
      const next = retargetNs(ns, toolsDoc, latest);
      if (latest && next) map.set(ns, next);
      else warnings.push("A cabinet tool was not in the newest tools version, so it kept the version it was saved with.");
    }
  }
  return { map, warnings, toolVersion: latest };
}

function namespaceMapper(map, { rejectLocal = false } = {}) {
  return (ns) => {
    if (map.has(ns)) return map.get(ns);
    if (rejectLocal && parseNs(ns)?.kind === "local") return null;
    return ns;
  };
}

/** featurespecs for every Feature Studio the features use, trimmed and cached by namespace. */
async function specsFor(session, deps, source, features) {
  const db = dbOf(deps);
  const payloads = [];
  const seen = new Set();
  for (const ns of collectNamespaces(features.map((feature) => ({ namespace: feature.namespace })))) {
    const parsed = parseNs(ns);
    if (!parsed || parsed.kind === "other") continue;
    const id = parsed.kind === "local" ? `${source.documentId}:${ns}` : ns;
    if (seen.has(id)) continue;
    seen.add(id);
    const key = `specs:${id}`;
    const cached = await db.cacheGet(key);
    if (cached?.payload?.featureSpecs) {
      payloads.push(cached.payload);
      continue;
    }
    const path = parsed.kind === "local"
      ? `/featurestudios/d/${source.documentId}/w/${source.workspaceId}/e/${parsed.elementId}/featurespecs`
      : `/featurestudios/d/${parsed.documentId}/v/${parsed.versionId}/e/${parsed.elementId}/featurespecs`;
    try {
      const trimmed = trimSpecs(await onshapeJson(session, deps, documentPath(session.server, version(deps), path)));
      await db.cachePut(key, parsed.microversionId, trimmed);
      payloads.push(trimmed);
    } catch {
      // overrides list falls back to "no specs"; saving still works
    }
  }
  return specIndex(payloads);
}

/** Set a posted feature's suppressed flag (used to park a half-finished copy; nothing is deleted). */
async function suppressFeature(session, deps, target, feature) {
  const body = featureCall({ ...feature, suppressed: true, name: `FAILED COPY - ${feature.name || "feature"}` });
  const path = documentPath(
    session.server,
    version(deps),
    `/partstudios/d/${target.documentId}/w/${target.workspaceId}/e/${target.elementId}/features/featureid/${feature.featureId}`,
  );
  const response = await onshape(session, deps, path, { method: "POST", body });
  return response.ok;
}

/**
 * Post the planned features one at a time. Onshape gives each a new id; later features are
 * re-pointed at it before they are posted. If Onshape refuses one, the ones already posted in this
 * request are suppressed and renamed "FAILED COPY - ..." (not deleted) and the error says which.
 */
function sketchFrameScript(ids) {
  for (const id of ids) if (!/^[A-Za-z0-9_]{1,40}$/.test(id)) throw new Error("bad feature id");
  const list = ids.map((id) => `"${id}"`).join(", ");
  return `function(context is Context, queries) {
  var out = {};
  for (var fid in [${list}]) {
    var edges = qCreatedBy(makeId(fid), EntityType.EDGE);
    if (size(evaluateQuery(context, edges)) == 0) continue;
    var pl = evOwnerSketchPlane(context, { "entity" : qNthElement(edges, 0) });
    out[fid] = { "o" : [pl.origin[0] / meter, pl.origin[1] / meter, pl.origin[2] / meter], "n" : [pl.normal[0], pl.normal[1], pl.normal[2]], "x" : [pl.x[0], pl.x[1], pl.x[2]] };
  }
  return out;
}`;
}

/** getFeatureStatus for each feature: { id: { type: "OK" | "INFO" | "WARNING" | "ERROR", message } }. */
async function featureStatuses(session, deps, where, ids) {
  const safe = ids.filter((id) => /^[A-Za-z0-9_]{1,40}$/.test(id));
  if (!safe.length) return {};
  const script = `function(context is Context, queries) {
  var out = {};
  for (var fid in [${safe.map((id) => `"${id}"`).join(", ")}]) {
    var s = getFeatureStatus(context, makeId(fid));
    if (s != undefined) out[fid] = { "type" : s.statusType ~ "", "message" : s.statusMsg == undefined ? "" : s.statusMsg ~ "" };
  }
  return out;
}`;
  try {
    const payload = await onshapeJson(
      session,
      deps,
      documentPath(session.server, version(deps), `/partstudios/d/${where.documentId}/w/${where.workspaceId}/e/${where.elementId}/featurescript?rollbackBarIndex=-1`),
      { method: "POST", body: { script } },
    );
    return payload?.result ? fsValue(payload.result) || {} : {};
  } catch {
    return {};
  }
}

function fsValue(value) {
  const type = value?.btType || "";
  if (type.endsWith("BTFSValueMap")) return Object.fromEntries((value.value || []).map((entry) => [fsValue(entry.key), fsValue(entry.value)]));
  if (type.endsWith("BTFSValueArray")) return (value.value || []).map(fsValue);
  return value?.value;
}

/** World frames (meters) of sketches, by feature id: { o, x, n }. */
async function sketchFrames(session, deps, where, ids) {
  if (!ids.length) return {};
  const payload = await onshapeJson(
    session,
    deps,
    documentPath(session.server, version(deps), `/partstudios/d/${where.documentId}/w/${where.workspaceId}/e/${where.elementId}/featurescript?rollbackBarIndex=-1`),
    { method: "POST", body: { script: sketchFrameScript(ids) } },
  );
  return payload?.result ? fsValue(payload.result) || {} : {};
}

/**
 * New named mate connectors for Save: [{ name, pickId }] -> Mate Connector features on the
 * cabinet's sketch points. A pick has to be a point of one of the cabinet's sketches being saved.
 */
async function connectorsToAdd(session, deps, source, cabinet, featureIds, wanted) {
  const rows = (Array.isArray(wanted) ? wanted : [])
    .map((row) => ({ name: String(row?.name || "").trim().slice(0, 80), pickId: String(row?.pickId || "") }))
    .filter((row) => row.pickId);
  if (!rows.length) return [];
  if (rows.length > 12) throw new HttpError(400, "Add at most 12 mate connectors at a time.");
  for (const row of rows) {
    if (!row.name) throw new HttpError(400, "Every new mate connector needs a name.");
    if (!/^[A-Za-z0-9+/._-]{1,64}$/.test(row.pickId)) throw new HttpError(400, `The point for "${row.name}" was not understood. Pick it again.`);
  }
  const taken = new Set(namedConnectorsOf(cabinet).map((item) => item.name.toLowerCase()));
  for (const row of rows) {
    if (taken.has(row.name.toLowerCase())) throw new HttpError(400, `There is already a mate connector named "${row.name}" on this cabinet.`);
    taken.add(row.name.toLowerCase());
  }
  const saving = new Set(featureIds || cabinet.features.map((feature) => feature.featureId));
  for (const id of cabinet.baseSketchIds || []) saving.add(id);
  const sketches = cabinet.features.filter((feature) => isSketchFeature(feature) && saving.has(feature.featureId));
  const matches = (await runScript(session, deps, source, matchPicksScript(rows.map((row) => row.pickId), sketches))) || {};
  const root = cabinet.features.find(isCabinetRoot);
  return rows.map((row) => {
    const hit = matches[row.pickId] || { kind: "missing" };
    if (hit.s && hit.p) return namedConnectorFeature({ name: row.name, sketchFeatureId: hit.s, pointId: hit.p, rootFeatureId: root?.featureId });
    if (hit.s && hit.e) return namedConnectorFeature({ name: row.name, sketchFeatureId: hit.s, edgeId: hit.e, inference: hit.c, rootFeatureId: root?.featureId });
    throw new HttpError(400, pickProblem(row.name, hit.kind));
  });
}

/** Plain words for a connector pick that is not on one of the cabinet's sketches. */
function pickProblem(name, kind) {
  const tail = "Pick a point or line of one of this cabinet's own sketches (a line gives its midpoint, an arc its center).";
  if (kind === "vertex") return `The point picked for "${name}" is not on any of this cabinet's sketches (it may belong to another cabinet or a part). ${tail}`;
  if (kind === "edge") return `The edge picked for "${name}" is not a line of this cabinet's sketches. ${tail}`;
  if (kind === "missing") return `The pick for "${name}" is not in this Part Studio any more (it changed after you clicked it). Click it again.`;
  return `The pick for "${name}" is a ${kind || "face"}, not a point. ${tail}`;
}

function pickCheckScript(pickId) {
  if (!/^[A-Za-z0-9+/._-]{1,64}$/.test(String(pickId || ""))) throw new Error("bad pick id");
  return `function(context is Context, queries) {
  var q = { "queryType" : QueryType.TRANSIENT, "transientId" : "${pickId}" } as Query;
  var found = evaluateQuery(context, q);
  if (size(found) == 0) return { "found" : false };
  if (size(evaluateQuery(context, qEntityFilter(q, EntityType.VERTEX))) > 0) {
    var p = evVertexPoint(context, { "vertex" : q });
    return { "found" : true, "kind" : "vertex", "p" : [p[0] / meter, p[1] / meter, p[2] / meter] };
  }
  var kind = "face or edge";
  if (size(evaluateQuery(context, qBodyType(qEntityFilter(q, EntityType.BODY), BodyType.MATE_CONNECTOR))) > 0) kind = "mate connector";
  else if (size(evaluateQuery(context, qEntityFilter(q, EntityType.BODY))) > 0) kind = "part";
  return { "found" : true, "kind" : kind };
}`;
}

async function runScript(session, deps, where, script) {
  const payload = await onshapeJson(
    session,
    deps,
    documentPath(session.server, version(deps), `/partstudios/d/${where.documentId}/w/${where.workspaceId}/e/${where.elementId}/featurescript?rollbackBarIndex=-1`),
    { method: "POST", body: { script } },
  );
  return payload?.result ? fsValue(payload.result) : null;
}

/**
 * Check each Front center the panel just made and turn it so X is to your right,
 * Z up and Y into the cabinet (see frontCenterFix). One script call, plus one
 * update for each connector that came out turned wrong.
 * rows: [{ feature, sketchFeatureId, edgeId }]
 */
export async function squareFrontCenters(session, deps, where, rows, warnings = []) {
  const mine = rows.filter((row) => row.feature?.featureId && row.sketchFeatureId && row.edgeId && frontTurnOf(row.feature));
  if (!mine.length) return 0;
  let checks = null;
  try {
    checks = await runScript(session, deps, where, frontCenterCheckScript(mine.map((row) => ({ connectorId: row.feature.featureId, sketchFeatureId: row.sketchFeatureId, edgeId: row.edgeId }))));
  } catch {
    checks = null;
  }
  if (!Array.isArray(checks)) {
    warnings.push("Front center could not be checked. Look at it in the model: Z should point up and X to the right as you face the cabinet.");
    return 0;
  }
  let fixed = 0;
  for (let index = 0; index < mine.length; index += 1) {
    const fix = frontCenterFix(mine[index].feature, checks[index]);
    if (!fix) continue;
    if (fix.warning) {
      warnings.push(fix.warning);
      continue;
    }
    const feature = withFrontTurn(mine[index].feature, fix.turn);
    await onshapeJson(
      session,
      deps,
      documentPath(session.server, version(deps), `/partstudios/d/${where.documentId}/w/${where.workspaceId}/e/${where.elementId}/features/featureid/${feature.featureId}`),
      { method: "POST", body: featureCall(feature) },
    );
    fixed += 1;
  }
  return fixed;
}

/** The sketch a cabinet is placed by (the one its main face edge is on, else its first base sketch). */
function placementSketchId(cabinet) {
  const root = cabinet.features.find(isCabinetRoot);
  const face = mainFaceEdge(root);
  const ids = new Set(cabinet.features.map((feature) => feature.featureId));
  if (face?.sketchFeatureId && ids.has(face.sketchFeatureId)) return face.sketchFeatureId;
  return cabinet.baseSketchIds?.[0] || null;
}

/**
 * Where a named connector sits in the cabinet's placement sketch, measured in the library tab:
 * { x, y, dz, name } in meters, or throws a readable error.
 */
async function connectorAnchor(session, deps, where, cabinet, connector, microversion = null) {
  const sketchId = placementSketchId(cabinet);
  if (!sketchId) throw new HttpError(400, "This cabinet has no sketch to place it by.");
  // The library does not change between saves, so the spot is kept per library microversion.
  const key = microversion ? `anchor:${where.documentId}:${microversion}:${connector.id}:${sketchId}` : null;
  const db = dbOf(deps);
  const saved = key ? await db.cacheGet(key) : null;
  if (saved?.payload?.local) return { ...saved.payload.local, name: connector.name };
  const frames = await runScript(session, deps, where, connectorFrameScript(connector.id, sketchId));
  if (!frames?.c) throw new HttpError(400, `Mate connector "${connector.name}" could not be read in the library tab. Open the tab and check it has no error.`);
  const local = connectorInSketch(frames);
  if (!local) throw new HttpError(400, `The sketch of ${cabinet.name} could not be measured in the library tab.`);
  if (key) await db.cachePut(key, microversion, { local });
  return { ...local, name: connector.name };
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const plus = (a, b, k = 1) => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];

async function postFeatureList(session, deps, target, items, { source = null, main = null, warnings = [], sourceMicroversion = null } = {}) {
  const idMap = new Map();
  const posted = [];
  const regen = [];
  let frames = null;
  let oldCorner = null;
  let move = null;
  const faceItems = items.filter((item) => item.faceSketch);
  if (main && source && faceItems.length) {
    const ids = [main.sourceId, ...faceItems.map((item) => item.sourceId)];
    // Library sketches only move when the library changes: kept per library microversion.
    const key = sourceMicroversion ? `frames:${source.documentId}:${sourceMicroversion}:${ids.join(",")}` : null;
    const saved = key ? await dbOf(deps).cacheGet(key) : null;
    frames = saved?.payload?.frames || (await sketchFrames(session, deps, source, ids));
    if (key && !saved) await dbOf(deps).cachePut(key, sourceMicroversion, { frames });
    const f = frames[main.sourceId];
    if (f) oldCorner = plus(plus(f.o, f.x, main.corner.x), cross(f.n, f.x), main.corner.y);
    else warnings.push("The main cabinet sketch could not be measured, so sketches on cabinet faces were not moved. Check where they landed.");
  }
  const path = documentPath(
    session.server,
    version(deps),
    `/partstudios/d/${target.documentId}/w/${target.workspaceId}/e/${target.elementId}/features`,
  );
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    let feature = remapFeatureRefs(structuredClone(item.feature), idMap);
    if (item.faceSketch && move) {
      const f = frames?.[item.sourceId];
      if (f) feature = translateSketchGeometry(feature, dot(move, f.x), dot(move, cross(f.n, f.x)));
      else warnings.push(`${item.name} could not be measured, so it was not moved with the cabinet. Check where it landed.`);
    }
    const response = await onshape(session, deps, path, { method: "POST", body: featureCall(feature) });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    const failedAnchor = item.anchorSketch && payload?.featureState?.featureStatus === "ERROR";
    if (failedAnchor) posted.push({ name: item.name, feature: payload.feature, sourceId: item.sourceId });
    if (!response.ok || !payload?.feature?.featureId || failedAnchor) {
      const parked = [];
      for (const done of posted.reverse()) {
        try {
          if (await suppressFeature(session, deps, target, done.feature)) parked.push(done.name);
        } catch {
          // keep going; the error below lists what was posted
        }
      }
      const reason = payload?.message || text.slice(0, 300) || response.statusText;
      const message = failedAnchor
        ? `"${item.name}" could not be placed on the picked point, so the cabinet was stopped there. What was added is suppressed and named FAILED COPY (nothing deleted). Click the point again and insert.`
        : `Onshape refused "${item.name}" (${index + 1} of ${items.length}): ${String(reason).slice(0, 300)}`;
      throw new HttpError(502, message, {
        posted: posted.length,
        parkedAsSuppressed: parked,
      });
    }
    const newId = payload.feature.featureId;
    if (item.sourceId) idMap.set(item.sourceId, newId);
    posted.push({ name: item.name, feature: payload.feature, sourceId: item.sourceId });
    if (item.mainSketch && oldCorner && main.landing) {
      // Slid on the Top plane: the corner is where it was sent, no need to measure.
      move = plus(main.landing, oldCorner, -1);
    } else if (item.mainSketch && oldCorner) {
      const after = await sketchFrames(session, deps, target, [newId]);
      if (after[newId]) move = plus(after[newId].o, oldCorner, -1);
      else warnings.push("The placed cabinet sketch could not be measured, so sketches on cabinet faces were not moved. Check where they landed.");
    }
    const status = payload.featureState?.featureStatus || "OK";
    if (status === "ERROR" || status === "WARNING") regen.push({ name: item.name, status });
  }
  return { posted: posted.map((row) => row.feature.featureId), features: posted.map((row) => row.feature), regen, idMap };
}

/**
 * One picture per cabinet, even with several cabinets in one library tab. Each Cabinet Shape makes
 * a composite part holding all of that cabinet's parts (doors and drawers too), so the picture is
 * Onshape's shaded view of that one composite part, looking at the cabinet's front from above.
 * (The old code fetched the part's thumbnail *info* JSON and sent it as if it were the image.)
 * Falls back to the tab's own thumbnail when a cabinet has no composite part.
 */
async function handleThumbnail(request, session, deps) {
  const url = new URL(request.url);
  const elementId = url.searchParams.get("elementId");
  const cabinetId = url.searchParams.get("cabinetId");
  if (!isOnshapeId(elementId || "") || !cabinetId) throw new HttpError(400, "elementId and cabinetId are required.");
  const library = await loadLibrary(session, deps, { refresh: false, documentId: url.searchParams.get("documentId") });
  const category = findCategory(library, elementId);
  const cabinet = findCabinet(category, cabinetId);
  if (!cabinet) throw new HttpError(404, "That cabinet is not in the cached library.");
  const db = dbOf(deps);
  const partKey = `thumb2:${library.documentId}:${elementId}:${cabinetId}`;
  const elementKey = `thumb2:${library.documentId}:${elementId}:element`;
  const cachedPart = await db.thumbnailGet(partKey);
  if (thumbnailIsFresh(cachedPart, library.microversion)) {
    return { contentType: cachedPart.content_type, base64: cachedPart.content_base64, scope: "cabinet" };
  }
  if (!category.composites) {
    const where = { documentId: library.documentId, workspaceId: library.workspaceId, elementId };
    try {
      category.composites = (await runScript(session, deps, where, compositePartsScript(category.cabinets.map((item) => ({ rootId: item.rootId || item.id, featureIds: (item.features || []).map((feature) => feature.featureId) }))))) || {};
    } catch {
      category.composites = {};
    }
    await db.cachePut(cacheKey(library.documentId, library.workspaceId), library.microversion, library);
  }
  const partId = (category.composites[cabinet.rootId || cabinet.id] || [])[0];
  if (partId) {
    const view = documentPath(
      session.server,
      version(deps),
      `/parts/d/${library.documentId}/w/${library.workspaceId}/e/${elementId}/partid/${encodeURIComponent(partId)}/shadedviews?viewMatrix=${cabinet.viewMatrix || ISO_VIEW}&outputHeight=300&outputWidth=300&pixelSize=0&edges=show&useAntiAliasing=true`,
    );
    try {
      const payload = await onshapeJson(session, deps, view);
      const base64 = Array.isArray(payload?.images) ? payload.images[0] : null;
      if (typeof base64 === "string" && base64.startsWith("iVBOR")) {
        await db.thumbnailPut({ cache_key: partKey, microversion: library.microversion, content_type: "image/png", content_base64: base64 });
        return { contentType: "image/png", base64, scope: "cabinet" };
      }
    } catch {
      // fall back to the tab picture below
    }
  }
  const cachedElement = await db.thumbnailGet(elementKey);
  if (thumbnailIsFresh(cachedElement, library.microversion)) {
    return { contentType: cachedElement.content_type, base64: cachedElement.content_base64, scope: "element" };
  }
  const image = await fetchElementThumbnail(session, deps, library, elementId);
  const bytes = new Uint8Array(await image.arrayBuffer());
  const contentType = image.headers.get("content-type") || "image/png";
  if (!/^image\//.test(contentType)) throw new HttpError(404, "Onshape did not return a picture for this tab.");
  const base64 = encodeBase64(bytes);
  await db.thumbnailPut({ cache_key: elementKey, microversion: library.microversion, content_type: contentType, content_base64: base64 });
  return { contentType, base64, scope: "element" };
}

const ISO_VIEW = "0.612,0.612,0,0,-0.354,0.354,0.707,0,0.707,-0.707,0.707,0";

/**
 * Composite part(s) of each cabinet, keyed by root id. The Cabinet Shape either makes the
 * composite itself (Sofa Fascia) or its parts land in one (Storage Console); the root is tried
 * first, then every feature of the cabinet.
 */
function compositePartsScript(cabinets) {
  const ok = (id) => /^[A-Za-z0-9_]{1,40}$/.test(id);
  const map = cabinets
    .filter((item) => ok(item.rootId))
    .map((item) => `"${item.rootId}" : [${[item.rootId, ...item.featureIds.filter(ok)].map((id) => `"${id}"`).join(", ")}]`)
    .join(", ");
  return `function(context is Context, queries) {
  var out = {};
  for (var entry in { ${map} }) {
    var found = [];
    for (var fid in entry.value) {
      var q = qCreatedBy(makeId(fid), EntityType.BODY);
      found = transientQueriesToStrings(evaluateQuery(context, qUnion([qBodyType(q, BodyType.COMPOSITE), qCompositePartsContaining(q)])));
      if (size(found) > 0) break;
    }
    out[entry.key] = found;
  }
  return out;
}`;
}

async function fetchElementThumbnail(session, deps, library, elementId) {
  const sized = documentPath(
    session.server,
    version(deps),
    `/thumbnails/d/${library.documentId}/w/${library.workspaceId}/e/${elementId}/s/300x300`,
  );
  let image = await onshape(session, deps, sized, { accept: "image/png,image/jpeg,*/*" });
  if (!image.ok) {
    const plain = documentPath(
      session.server,
      version(deps),
      `/thumbnails/d/${library.documentId}/w/${library.workspaceId}/e/${elementId}`,
    );
    image = await onshape(session, deps, plain, { accept: "image/png,image/jpeg,*/*" });
  }
  if (!image.ok) throw new HttpError(404, "Onshape did not return a thumbnail for this tab.");
  return image;
}

function withCalls(deps, body) {
  return { ...body, apiCalls: deps.apiCalls?.length || 0 };
}

/** Cabinet Drawings document (SYSTEM FILES / DRAWING TEMPLATES). Env CABINET_DRAWINGS_DOCUMENT_ID overrides. */
const DEFAULT_DRAWINGS_DOCUMENT_ID = "8c8e28bba48e1b167d6df3de";

function validTemplate(template) {
  if (!template || typeof template !== "object") return null;
  const ok = ["documentId", "workspaceId", "elementId"].every((key) => isOnshapeId(String(template[key] || "")));
  return ok ? { name: String(template.name || ""), documentId: template.documentId, workspaceId: template.workspaceId, elementId: template.elementId } : null;
}

async function drawingTemplates(session, deps) {
  const documentId = deps.env("CABINET_DRAWINGS_DOCUMENT_ID") || DEFAULT_DRAWINGS_DOCUMENT_ID;
  if (!isOnshapeId(documentId)) return { templates: [], note: "CABINET_DRAWINGS_DOCUMENT_ID is not an Onshape document id." };
  const key = `drawing-templates:${documentId}`;
  const cached = await dbOf(deps).cacheGet(key);
  if (cached?.payload && cached.updated_at && Date.now() - Date.parse(cached.updated_at) < 6 * 60 * 60 * 1000) return cached.payload;
  let workspaceId = null;
  try {
    workspaceId = await resolveWorkspace(session, deps, documentId);
  } catch {
    return { templates: [], note: "The Cabinet Drawings document could not be opened with this Onshape login." };
  }
  const elements = await onshapeJson(session, deps, documentPath(session.server, version(deps), `/documents/d/${documentId}/w/${workspaceId}/elements`));
  const payload = { templates: templatesFrom(elements, documentId, workspaceId), documentId };
  if (payload.templates.length) await dbOf(deps).cachePut(key, "templates", payload);
  return payload;
}

async function defaultTemplate(session, deps) {
  try {
    return (await drawingTemplates(session, deps)).templates[0] || null;
  } catch {
    return null;
  }
}

function stripNodeIds(value) {
  if (Array.isArray(value)) return value.map(stripNodeIds);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) if (key !== "nodeId") out[key] = stripNodeIds(item);
    return out;
  }
  return value;
}

function withNamespace(value, namespace) {
  if (Array.isArray(value)) return value.map((item) => withNamespace(item, namespace));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = key === "namespace" && item ? namespace : withNamespace(item, namespace);
    return out;
  }
  return value;
}

const paramValue = (params, id) => (params || []).find((item) => item.parameterId === id);

/**
 * The one update call after a tab copy (pure, unit-tested): the copied Job Settings get this
 * job's settings (same Feature Studio, the library's tools version), the cabinet number
 * starts where the job is, the room is typed in, and other cabinets that shared the
 * library tab are suppressed.
 */
export function tabUpdateFeatures({ category, cabinet, job, number, room }) {
  const features = [];
  const root = cabinet.features.find(isCabinetRoot);
  const settingsId = category.jobSettingsFeatureId;
  if (settingsId && job?.jobSettings && root) {
    const rootNs = parseNs(root.namespace);
    const jobNs = parseNs(job.jobSettings.namespace);
    if (rootNs?.elementId && jobNs?.elementId === rootNs.elementId) {
      const parameters = withNamespace(job.jobSettings.parameters, root.namespace).map((item) =>
        item.parameterId === "cabStart" && number ? { ...item, expression: String(number), value: Number(number) } : item);
      features.push({ btType: "BTMFeature-134", featureId: settingsId, featureType: job.jobSettings.featureType, namespace: root.namespace, parameters });
    }
  }
  if (room && root && paramValue(root.parameters, "roomTyped")) {
    const typed = { ...paramValue(root.parameters, "roomTyped"), value: String(room).slice(0, 60) };
    delete typed.nodeId;
    features.push({ btType: "BTMFeature-134", featureId: root.featureId, featureType: root.featureType, namespace: root.namespace, parameters: [typed] });
  }
  const mine = new Set(cabinet.features.map((feature) => feature.featureId));
  const suppress = [];
  for (const other of category.cabinets || []) {
    if (other.id === cabinet.id) continue;
    for (const feature of other.features || []) if (!mine.has(feature.featureId)) suppress.push(feature);
  }
  for (const feature of suppress) {
    if (features.some((row) => row.featureId === feature.featureId)) continue;
    features.push({ btType: "BTMFeature-134", featureId: feature.featureId, featureType: feature.featureType, namespace: feature.namespace || "", suppressed: true, parameters: [] });
  }
  return { features, suppressed: suppress.length, synced: features.some((row) => row.featureId === settingsId) };
}

/**
 * Insert "As its own tab" (Eli, Nov 30: copy a tab like Onshape's copy / paste): the
 * library tab is copied into the job document whole (1 call), then one update call ties it
 * to this job. Features stay editable. 2 calls per cabinet (+1 the first time a job is read).
 */
async function insertAsTab(session, deps, { target, library, category, cabinet, room, refresh }) {
  const startCalls = deps.apiCalls?.length || 0;
  const warnings = [];
  const { documentId, workspaceId } = target;
  const base = (suffix) => documentPath(session.server, version(deps), suffix);
  const job = await jobInfo(session, deps, target, { fresh: refresh });
  const tabs = await jobTabs(deps, documentId, workspaceId);
  const startAt = Number(paramValue(job.jobSettings?.parameters, "cabStart")?.expression || 1) || 1;
  const number = startAt + (job.cabinets || 0) + tabs.length;
  const copy = await onshapeJson(session, deps, base(`/elements/copyelement/${documentId}/workspace/${workspaceId}`), {
    method: "POST",
    body: { documentIdSource: library.documentId, workspaceIdSource: library.workspaceId, elementIdSource: category.elementId, anchorElementId: target.elementId },
  });
  const elementId = copy?.id || copy?.elementId;
  if (!elementId) throw new HttpError(502, "Onshape did not copy the library tab.");
  const update = tabUpdateFeatures({ category, cabinet, job, number, room });
  if (!job.jobSettings) warnings.push("This Part Studio has no Job Settings, so the new tab keeps the library's Job Settings. Add Job Settings here and press Refresh to tie new tabs to the job.");
  else if (!update.synced) warnings.push("The library tab's Job Settings could not be matched to this job's, so the new tab keeps the library's settings.");
  let status = null;
  if (update.features.length) {
    const result = await onshapeJson(session, deps, base(`/partstudios/d/${documentId}/w/${workspaceId}/e/${elementId}/features/updates`), {
      method: "POST",
      body: { btType: "BTUpdateFeaturesCall-1748", features: update.features, updateSuppressionAttributes: update.suppressed > 0 },
    });
    status = Object.values(result?.featureStates || {}).map((row) => row?.featureStatus);
    if (status.includes("ERROR")) warnings.push("A feature shows an error after the job settings were applied. Open the new tab to see why.");
  }
  const name = `Cab ${number} - ${cabinet.name}`;
  tabs.push({ elementId, name, number, cabinet: cabinet.name });
  await dbOf(deps).cachePut(jobTabsKey(documentId, workspaceId), "tabs", { tabs });
  return { ok: true, mode: "tab", cabinet: cabinet.name, elementId, tabName: copy?.name || null, number, suppressed: update.suppressed, warnings, apiCalls: (deps.apiCalls?.length || 0) - startCalls };
}

/** Copied cabinet tabs ("As its own tab" inserts) recorded per job document. */
function jobTabsKey(documentId, workspaceId) {
  return `jobtabs:${documentId}:${workspaceId}`;
}

async function jobTabs(deps, documentId, workspaceId) {
  const row = await dbOf(deps).cacheGet(jobTabsKey(documentId, workspaceId));
  return Array.isArray(row?.payload?.tabs) ? row.payload.tabs : [];
}

/**
 * Build all assemblies: the whole job in one batch (Eli, Nov 30). Reads each Part Studio
 * once (one FeatureScript scan), the tab list once, then for each cabinet not built yet:
 * Cab N assembly, one instance call (box + every door/drawer composite), one mate per
 * connector pair, one drawing. Then one call writes every title block (and names copied
 * tabs), and the Job assembly gets every new Cab N in one call.
 * Door/drawer sub-assemblies are no longer made (2 calls each): the composites already
 * keep each door or drawer together and they still move on their mates.
 */
async function buildAssemblies(session, deps, { target, templates = {}, template = null, dryRun = false }) {
  const warnings = [];
  const startCalls = deps.apiCalls?.length || 0;
  const { documentId, workspaceId } = target;
  const base = (suffix) => documentPath(session.server, version(deps), suffix);
  const calls = () => (deps.apiCalls?.length || 0) - startCalls;
  const customIds = {
    ...DEFAULT_CUSTOM_PROPERTY_IDS,
    ...(deps.env("DRAWER_EXTENSION_PROPERTY_ID") ? { "Drawer Extension": deps.env("DRAWER_EXTENSION_PROPERTY_ID") } : {}),
    ...(deps.env("HINGE_ANGLE_PROPERTY_ID") ? { "Hinge Angle": deps.env("HINGE_ANGLE_PROPERTY_ID") } : {}),
  };
  const tabs = await jobTabs(deps, documentId, workspaceId);
  const elements = await onshapeJson(session, deps, base(`/documents/d/${documentId}/w/${workspaceId}/elements`));
  const elementList = Array.isArray(elements) ? elements : [];
  const present = new Set(elementList.map((element) => element.id));
  // cabinet tabs: the ones this panel copied in, plus any Part Studio named "Cab N - ..." (same thing, survives a lost record)
  const namedTabs = elementList
    .filter((element) => String(element.elementType || "").toUpperCase() === "PARTSTUDIO" && /^Cab \S+ - /.test(element.name || ""))
    .map((element) => element.id);
  const studios = [...new Set([target.elementId, ...tabs.map((tab) => tab.elementId), ...namedTabs])];
  const sources = [];
  for (const elementId of studios) {
    if (!present.has(elementId)) continue;
    const scan = parseScan(await runScript(session, deps, { documentId, workspaceId, elementId }, jobScanScript(customIds)));
    sources.push({ elementId, scan });
  }
  const taken = new Set(elementList.map((element) => element.name));
  const all = cabinetsFromScans(sources);
  const cabinets = [];
  for (const cab of all) {
    const name = tabName(cab.number, "cabinet");
    if (taken.has(name)) continue;
    if (!cab.box) {
      warnings.push(`Cab ${cab.number}: no box composite ending in "(#${cab.number})", so it was skipped.`);
      continue;
    }
    for (const unit of cab.missing) warnings.push(`Cab ${cab.number}: no composite part named "${unit}", so it was left out.`);
    const picked = Object.prototype.hasOwnProperty.call(templates || {}, cab.number) ? templates[cab.number] : template;
    cabinets.push({ ...cab, name, template: picked === false ? false : validTemplate(picked) });
  }
  const already = all.filter((cab) => taken.has(tabName(cab.number, "cabinet"))).map((cab) => cab.number);
  const job = elementList.find((element) => element.name === JOB_ASSEMBLY_NAME && String(element.elementType || "").toUpperCase() === "ASSEMBLY");
  const summary = cabinets.map((cab) => ({
    number: cab.number,
    name: cab.name,
    box: cab.box.name,
    units: cab.units.map((unit) => unit.name),
    pairs: cab.units.reduce((sum, unit) => sum + unit.pairs.length, 0),
    template: cab.template === false ? false : cab.template?.name || null,
  }));
  if (dryRun || !cabinets.length) {
    if (!cabinets.length) warnings.push(already.length ? `Every cabinet already has its assembly (${already.map((n) => `Cab ${n}`).join(", ")}).` : "No cabinets with door, drawer or rollout connectors were found (Round 39 tools make them).");
    return { dryRun, cabinets: summary, already, warnings, calls: calls(), estimate: buildCallCount({ partStudios: 0, cabinets: summary, createJob: !job }) - 1 };
  }
  let fallback = null;
  const templateFor = async (cab) => {
    if (cab.template === false) return false;
    if (cab.template) return cab.template;
    if (fallback === null) fallback = (await defaultTemplate(session, deps)) || false;
    return fallback;
  };
  const created = [];
  try {
    for (const cab of cabinets) {
      const made = await onshapeJson(session, deps, base(`/assemblies/d/${documentId}/w/${workspaceId}`), { method: "POST", body: { name: cab.name } });
      const assemblyId = made?.id || made?.elementId;
      if (!assemblyId) throw new HttpError(502, `Onshape did not make the "${cab.name}" assembly.`);
      const row = { number: cab.number, name: cab.name, assemblyId, mates: 0, drawing: null, box: cab.box };
      created.push(row);
      const parts = [cab.box, ...cab.units.map((unit) => unit.part)];
      const response = await onshapeJson(session, deps, base(`/assemblies/d/${documentId}/w/${workspaceId}/e/${assemblyId}/transformedinstances`), {
        method: "POST",
        body: instancesBody(parts.map((part) => partInstance(documentId, cab.elementId, part.partId))),
      });
      const paths = insertedPaths(response);
      if (paths.length !== parts.length) throw new HttpError(502, `Onshape did not place every part in ${cab.name}.`);
      for (let index = 0; index < cab.units.length; index += 1) {
        const unit = cab.units[index];
        for (const pair of unit.pairs) {
          await onshapeJson(session, deps, base(`/assemblies/d/${documentId}/w/${workspaceId}/e/${assemblyId}/features`), {
            method: "POST",
            body: mateFeature({
              name: `${unit.name} ${pair.kind === "revolute" ? "Hinge" : pair.kind === "slider" ? "Slide" : "Center"}`,
              kind: pair.kind,
              unitSide: { featureId: pair.unitSide.id, path: paths[index + 1] },
              boxSide: { featureId: pair.boxSide.id, path: paths[0] },
              limitExpression: limitFor(pair.kind, unit.part.properties),
            }),
          });
          row.mates += 1;
        }
      }
      const drawingTemplate = await templateFor(cab);
      if (drawingTemplate !== false) {
        try {
          const drawing = await onshapeJson(session, deps, base(`/drawings/d/${documentId}/w/${workspaceId}/create`), {
            method: "POST",
            body: drawingCreateBody({ name: tabName(cab.number, "drawing"), documentId, workspaceId, assemblyElementId: assemblyId, template: drawingTemplate }),
          });
          row.drawing = drawing?.id || null;
        } catch (error) {
          warnings.push(`${cab.name}: the drawing was not made (${error instanceof Error ? error.message : "Onshape refused it"}).`);
        }
      }
    }
    // Every title block (and the copied cabinet tabs' names) in one call.
    const rows = created.map((row) => ({ elementId: row.assemblyId, properties: titleMetadataBody(row.box.properties)?.properties || [] }));
    for (const tab of tabs) {
      const cab = cabinets.find((item) => item.elementId === tab.elementId);
      if (cab && tab.name && !taken.has(tab.name)) rows.push({ elementId: tab.elementId, properties: [{ propertyId: NAME_PROPERTY_ID, value: tab.name.replace(/^Cab \S+/, `Cab ${cab.number}`) }] });
    }
    const body = bulkMetadataBody(session.server, documentId, workspaceId, rows);
    if (body.items.length) {
      try {
        await onshapeJson(session, deps, base(`/metadata/d/${documentId}/w/${workspaceId}`), { method: "POST", body });
      } catch {
        warnings.push("Title 1-3 were not copied to the cabinet assemblies, so the drawing title blocks may be blank.");
      }
    }
    const jobId = job?.id || job?.elementId || (await (async () => {
      const made = await onshapeJson(session, deps, base(`/assemblies/d/${documentId}/w/${workspaceId}`), { method: "POST", body: { name: JOB_ASSEMBLY_NAME } });
      return made?.id || made?.elementId;
    })());
    await onshapeJson(session, deps, base(`/assemblies/d/${documentId}/w/${workspaceId}/e/${jobId}/transformedinstances`), {
      method: "POST",
      body: instancesBody(created.map((row) => assemblyInstance(documentId, row.assemblyId))),
    });
  } catch (error) {
    warnings.push(`The build stopped: ${error instanceof Error ? error.message : "Onshape refused a step."} What was made is kept (nothing deleted).`);
  }
  return {
    built: created.map(({ box, ...row }) => row),
    cabinets: summary,
    already,
    warnings,
    calls: calls(),
  };
}

function encodeBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export async function handleRequest(request, deps) {
  deps.apiCalls = [];
  const env = deps.env;
  const cors = corsHeaders(request, env);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  try {
    const route = routeOf(request);
    if (request.method === "GET" && route === "/health") {
      return json({ ok: true, service: "outback-cabinet-library" }, 200, cors);
    }
    if (request.method === "GET" && route === "/keep-alive") {
      const token = request.headers.get("x-keep-alive-token") || "";
      if (!token || token !== env("KEEPALIVE_TOKEN")) throw new HttpError(401, "Keep-alive token does not match.");
      await dbOf(deps).touchHeartbeat();
      return json({ ok: true, pingedAt: new Date().toISOString() }, 200, cors);
    }
    if (request.method === "GET" && route === "/oauth/start") {
      const url = new URL(request.url);
      const returnTo = url.searchParams.get("return_to") || "";
      if (!allowedReturnTo(returnTo)) throw new HttpError(400, "return_to is not an Outback panel URL.");
      const server = assertOnshapeOrigin(url.searchParams.get("server"));
      const state = randomToken(24);
      await dbOf(deps).saveState(state, returnTo, server);
      const authorizeUrl = buildAuthorizeUrl({
        clientId: requiredEnv(deps, "ONSHAPE_CLIENT_ID"),
        redirectUri: redirectUriFor(request),
        state,
        companyId: url.searchParams.get("company_id") || url.searchParams.get("companyId"),
      });
      return json({ authorizeUrl }, 200, cors);
    }
    if (request.method === "POST" && route === "/oauth/exchange") {
      const body = await readJson(request);
      if (!body.code || !body.state) throw new HttpError(400, "code and state are required.");
      const row = await dbOf(deps).consumeState(body.state);
      if (!row) throw new HttpError(400, "Sign-in state was not found. Start again.");
      if (Date.now() - Date.parse(row.created_at || 0) > STATE_TTL_MS) {
        throw new HttpError(400, "Sign-in expired. Start again.");
      }
      const redirectUri = redirectUriFor(request);
      const tokenResponse = await deps.fetch(OAUTH_TOKEN, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: authorizationCodeBody({
          code: body.code,
          clientId: requiredEnv(deps, "ONSHAPE_CLIENT_ID"),
          clientSecret: requiredEnv(deps, "ONSHAPE_CLIENT_SECRET"),
          redirectUri,
        }),
      });
      const tokenJson = await tokenResponse.json().catch(() => ({}));
      if (!tokenResponse.ok || !tokenJson.access_token) {
        throw new HttpError(401, "Onshape did not return an access token.");
      }
      const server = assertOnshapeOrigin(row.server);
      const profileResponse = await deps.fetch(`${server}/api/users/sessioninfo`, {
        headers: {
          authorization: `Bearer ${tokenJson.access_token}`,
          accept: "application/json;charset=UTF-8; qs=0.09",
        },
      });
      const profileJson = await profileResponse.json().catch(() => ({}));
      if (!profileResponse.ok) throw new HttpError(401, "Onshape did not return the signed-in user.");
      const profile = parseSessionProfile(profileJson);
      if (!profile) throw new HttpError(502, "sessioninfo did not include an id or email. See docs/ASSUMPTIONS.md.");
      const secret = requiredEnv(deps, "TOKEN_ENCRYPTION_KEY");
      const sessionToken = randomToken(32);
      await dbOf(deps).insertSession({
        token_hash: await sha256Hex(sessionToken),
        onshape_user_id: profile.id,
        email: profile.email,
        name: profile.name,
        server,
        access_token_enc: await encryptString(secret, tokenJson.access_token),
        refresh_token_enc: tokenJson.refresh_token ? await encryptString(secret, tokenJson.refresh_token) : null,
        access_expires_at: accessExpiryDate(tokenJson).toISOString(),
      });
      const user = { id: profile.id, email: profile.email, name: profile.name };
      const canEdit = await isApproved(user, await dbOf(deps).allowlist(), parseAllowlistEnv(env("SAVE_ALLOWLIST")));
      return json({ sessionToken, user, canEdit }, 200, cors);
    }
    if (request.method === "GET" && route === "/session") {
      const session = await requireSession(request, deps);
      const canEdit = await approved(session, deps);
      return json({
        user: { id: session.onshapeUserId, email: session.email, name: session.name },
        canEdit,
        server: session.server,
      }, 200, cors);
    }
    if (request.method === "DELETE" && route === "/session") {
      const token = request.headers.get("x-outback-session") || "";
      if (token) {
        const row = await dbOf(deps).sessionByHash(await sha256Hex(token));
        if (row) await dbOf(deps).deleteSession(row.id);
      }
      return json({ ok: true }, 200, cors);
    }
    if (request.method === "GET" && (route === "/library" || route === "/library/thumbnail" || route === "/job")) {
      const session = await requireSession(request, deps);
      if (route === "/library") {
        const libraryUrl = new URL(request.url);
        const refresh = libraryUrl.searchParams.get("refresh") === "1";
        const library = await loadLibrary(session, deps, { refresh, documentId: libraryUrl.searchParams.get("documentId") });
        return json(withCalls(deps, publicLibrary(library)), 200, cors);
      }
      if (route === "/library/thumbnail") {
        return json(await handleThumbnail(request, session, deps), 200, cors);
      }
      const url = new URL(request.url);
      const source = {
        documentId: url.searchParams.get("documentId"),
        workspaceId: url.searchParams.get("workspaceId"),
        elementId: url.searchParams.get("elementId"),
      };
      if (![source.documentId, source.workspaceId, source.elementId].every((id) => isOnshapeId(id || ""))) {
        throw new HttpError(400, "documentId, workspaceId, and elementId are required.");
      }
      const featuresPayload = await onshapeJson(session, deps, featuresPath(session, deps, source.documentId, source.workspaceId, source.elementId));
      const features = featuresPayload?.features || [];
      const specs = await specsFor(session, deps, source, features);
      const statuses = await featureStatuses(session, deps, source, features.map((feature) => feature.featureId));
      return json(publicJob(features, (cabinet) => listOverrides(cabinet.features, specs), statuses), 200, cors);
    }
    if (request.method === "POST" && route === "/insert") {
      const session = await requireSession(request, deps);
      const body = await readJson(request);
      const target = body.target || {};
      if (![target.documentId, target.workspaceId, target.elementId].every((id) => isOnshapeId(id || ""))) {
        throw new HttpError(400, "Open a Part Studio workspace before inserting.");
      }
      if (body.workspaceOrVersion === "v") {
        throw new HttpError(400, "This tab is a version. Versions cannot be edited. Switch to a workspace.");
      }
      const pickId = typeof body.anchorSelectionId === "string" && /^[A-Za-z0-9+/._-]{1,64}$/.test(body.anchorSelectionId)
        ? body.anchorSelectionId
        : null;
      if (body.anchorSelectionId && !pickId) throw new HttpError(400, "The picked point id was not understood. Pick the point again.");
      if (!body.dryRun && body.requestId) {
        const db = dbOf(deps);
        const key = `insert-request:${String(body.requestId).slice(0, 80)}`;
        if (await db.cacheGet(key)) throw new HttpError(409, "That insert already ran. Refresh the Part Studio to see it.");
        await db.cachePut(key, "once", { at: new Date().toISOString() });
      }
      const library = await loadLibrary(session, deps, { refresh: false, documentId: body.libraryDocumentId });
      const category = findCategory(library, body.libraryElementId);
      const cabinet = findCabinet(category, body.cabinetId);
      if (!cabinet) throw new HttpError(404, "That cabinet is not in the library cache. Refresh the library and try again.");
      // Front center is the default placement. "corner" keeps the back-left placement.
      // Any other saved connector, including Center-Center, is used when the user picks it.
      const connectors = namedConnectorsOf(cabinet);
      let connector = null;
      if (body.connectorId === "corner") connector = null;
      else if (typeof body.connectorId === "string" && body.connectorId) {
        connector = connectors.find((item) => item.id === body.connectorId) || null;
        if (!connector) throw new HttpError(404, "That mate connector is not on this cabinet any more. Refresh the library and pick again.");
      } else if (connectors.length) {
        connector = connectors.find((item) => item.name.toLowerCase() === FRONT_CENTER_NAME.toLowerCase()) || connectors[0];
      }
      if (body.mode === "tab") {
        if (body.dryRun) return json(withCalls(deps, { dryRun: true, mode: "tab", cabinet: cabinet.name, estimate: 2, warnings: [] }), 200, cors);
        return json(withCalls(deps, await insertAsTab(session, deps, { target, library, category, cabinet, room: body.room, refresh: Boolean(body.refresh) })), 200, cors);
      }
      const librarySource = { documentId: library.documentId, workspaceId: library.workspaceId, elementId: category.elementId };
      const anchorPoint = connector ? await connectorAnchor(session, deps, librarySource, cabinet, connector, library.microversion) : null;
      const job = await jobInfo(session, deps, target, { fresh: Boolean(body.refresh) });
      const ns = await insertNamespaceMap(session, deps, target, collectNamespaces(cabinet.features));
      const planArgs = {
        cabinet,
        libraryJobSettingsId: category.jobSettingsFeatureId,
        targetJobSettingsId: job.jobSettingsFeatureId,
        room: body.room,
        pickId,
        anchorPoint,
        namespaceFor: namespaceMapper(ns.map, { rejectLocal: true }),
      };
      // The pick has to be a vertex that is in this Part Studio right now. A stale pick (the
      // geometry changed after it was clicked, or it came from another tab) is turned into an
      // empty query by Onshape, and the whole cabinet then fails (Eli's second Storage Console in
      // the r2 scratch tab, Nov 29). Check it before writing anything.
      let pickWorld = null;
      if (pickId) {
        const check = await runScript(session, deps, target, pickCheckScript(pickId));
        if (!check || !check.found) {
          throw new HttpError(400, "The picked point is not in this Part Studio any more (it changed after you clicked it, or it was picked in another tab). Click the point again, then insert.");
        }
        if (check.kind !== "vertex") {
          throw new HttpError(400, `The pick is a ${check.kind}, not a point. Click a corner (vertex) of a sketch or part, then insert.`);
        }
        pickWorld = { x: check.p[0], y: check.p[1], z: check.p[2] };
      }
      const plan = planInsert({ ...planArgs, pickWorld });
      if (!plan.ok) throw new HttpError(400, plan.error, plan.detail ? { detail: plan.detail } : undefined);
      const warnings = [...plan.warnings, ...ns.warnings];
      if (body.mode === "full") warnings.push("Assemblies are now made with Build all assemblies, once for the whole job. The parts went in.");
      if (body.dryRun) {
        return json(withCalls(deps, {
          dryRun: true,
          cabinet: cabinet.name,
          featureCount: plan.items.length,
          features: plan.items.map((item) => item.name),
          warnings,
          placements: plan.placements,
          connector: connector ? { id: connector.id, name: connector.name, at: anchorPoint } : null,
          toolVersion: ns.toolVersion ? { name: ns.toolVersion.name, id: ns.toolVersion.id } : null,
          items: body.debug ? plan.items : undefined,
        }), 200, cors);
      }
      const warningsBefore = [];
      const result = await postFeatureList(session, deps, target, plan.items, { source: librarySource, main: plan.main, warnings: warningsBefore, sourceMicroversion: library.microversion });
      warnings.push(...warningsBefore);
      for (const row of result.regen) warnings.push(`${row.name} shows ${row.status === "ERROR" ? "an error" : "a warning"} in the feature list. Open it to see why.`);
      {
        // One more cabinet in this Part Studio (numbering for "As its own tab"), no extra call.
        const key = `job:${target.documentId}:${target.workspaceId}:${target.elementId}`;
        const row = await dbOf(deps).cacheGet(key);
        if (row?.payload?.value) await dbOf(deps).cachePut(key, "ttl", { value: { ...row.payload.value, cabinets: (row.payload.value.cabinets || 0) + 1 } });
      }
      if (job.fromCache && result.regen.some((row) => row.status === "ERROR")) {
        // The saved Job Settings id may be old (deleted or replaced): read it again next time.
        await dbOf(deps).cacheDelete(`job:${target.documentId}:${target.workspaceId}:${target.elementId}`);
        warnings.push("If the error is about Job Settings, press Refresh and insert again.");
      }
      return json(withCalls(deps, {
        ok: true,
        cabinet: cabinet.name,
        featureIds: result.posted,
        features: plan.items.map((item) => item.name),
        warnings,
        placements: plan.placements,
        placedAtPick: Boolean(pickId),
        connector: connector ? connector.name : null,
        toolVersion: ns.toolVersion ? { name: ns.toolVersion.name, id: ns.toolVersion.id } : null,
      }), 200, cors);
    }
    if (request.method === "POST" && route === "/save") {
      const session = await requireSession(request, deps);
      if (!(await approved(session, deps))) {
        throw new HttpError(403, "You can browse and insert. Saving to the library is limited to people on the shop list.");
      }
      const body = await readJson(request);
      const source = body.source || {};
      if (![source.documentId, source.workspaceId, source.elementId].every((id) => isOnshapeId(id || ""))) {
        throw new HttpError(400, "Open the job Part Studio you want to save from.");
      }
      if (!isOnshapeId(body.targetElementId || "")) throw new HttpError(400, "Choose a library tab.");
      const library = await loadLibrary(session, deps, { refresh: false, documentId: body.libraryDocumentId });
      const category = findCategory(library, body.targetElementId);
      if (!category) throw new HttpError(404, "That library tab is not in the cache. Refresh and try again.");
      const guard = assertSaveTarget({ channel: channelOf(request), categoryName: category.name });
      if (!guard.ok) throw new HttpError(403, guard.error);
      if (source.documentId === library.documentId && source.elementId === category.elementId) {
        throw new HttpError(400, "That cabinet is already in this library tab.");
      }
      const sourceFeatures = await onshapeJson(session, deps, featuresPath(session, deps, source.documentId, source.workspaceId, source.elementId));
      const grouped = groupCabinets(sourceFeatures?.features || []);
      const cabinet = grouped.cabinets.find((item) => item.id === body.cabinetId);
      if (!cabinet) throw new HttpError(404, "That cabinet was not found in the open Part Studio. Load the cabinets again.");
      let featureIds = Array.isArray(body.featureIds) && body.featureIds.length ? body.featureIds : null;
      if (!featureIds) {
        // Nothing picked: copy the cabinet as it is, leaving out features that are broken in the job.
        const statuses = await featureStatuses(session, deps, source, cabinet.features.map((feature) => feature.featureId));
        featureIds = cabinet.features.filter((feature) => statuses[feature.featureId]?.type !== "ERROR").map((feature) => feature.featureId);
      }
      const ns = await saveNamespaceMap(session, deps, source, collectNamespaces(cabinet.features));
      const specs = await specsFor(session, deps, source, cabinet.features);
      const added = await connectorsToAdd(session, deps, source, cabinet, featureIds, body.connectors);
      const plan = planSave({
        connectors: added,
        cabinet,
        featureIds,
        sourceJobSettingsId: grouped.jobSettingsFeatureId,
        libraryJobSettingsId: category.jobSettingsFeatureId,
        name: body.name,
        namespaceFor: namespaceMapper(ns.map, { rejectLocal: true }),
        specsByType: specs,
        keepOverrideKeys: Array.isArray(body.overrideKeys) ? body.overrideKeys : Array.isArray(body.styleKeys) ? body.styleKeys : null,
        roomNames: roomNamesOf((sourceFeatures?.features || []).find((feature) => feature.featureId === grouped.jobSettingsFeatureId)),
      });
      if (!plan.ok) throw new HttpError(400, plan.error, plan.detail ? { detail: plan.detail } : undefined);
      if (body.dryRun) {
        return json(withCalls(deps, {
          dryRun: true,
          cabinet: body.name || cabinet.name,
          featureCount: plan.items.length,
          features: plan.items.map((item) => item.name),
          warnings: [...plan.warnings, ...ns.warnings],
          toolVersion: ns.version ? { name: ns.version.name, id: ns.version.id } : null,
          items: body.debug ? plan.items : undefined,
        }), 200, cors);
      }
      const libraryTarget = { documentId: library.documentId, workspaceId: library.workspaceId, elementId: category.elementId };
      const warnings = [...plan.warnings, ...ns.warnings];
      const result = await postFeatureList(session, deps, libraryTarget, plan.items, { source, main: plan.main, warnings });
      const face = mainFaceEdge(cabinet.features.find(isCabinetRoot));
      const madeFront = plan.items.some((item) => item.addedFrontCenter);
      if (madeFront && face?.sketchFeatureId) {
        const feature = result.features.find((row) => row.featureType === "mateConnector" && row.name === FRONT_CENTER_NAME);
        await squareFrontCenters(session, deps, libraryTarget, [{ feature, sketchFeatureId: result.idMap.get(face.sketchFeatureId), edgeId: face.entityId }], warnings);
      }
      await dbOf(deps).cacheDelete(cacheKey(library.documentId, library.workspaceId));
      for (const row of result.regen) warnings.push(`${row.name} shows ${row.status === "ERROR" ? "an error" : "a warning"} in the library tab. Open it to see why.`);
      return json(withCalls(deps, {
        ok: true,
        cabinet: body.name || cabinet.name,
        featureIds: result.posted,
        features: plan.items.map((item) => item.name),
        warnings,
        category: category.name,
        toolVersion: ns.version ? { name: ns.version.name, id: ns.version.id } : null,
      }), 200, cors);
    }
    if (request.method === "POST" && route === "/library/update-tools") {
      const session = await requireSession(request, deps);
      if (!(await approved(session, deps))) {
        throw new HttpError(403, "Updating the library is limited to people on the shop list.");
      }
      const body = await readJson(request);
      const result = await updateLibraryTools(session, deps, { dryRun: Boolean(body.dryRun) });
      return json(result, 200, cors);
    }
    if (request.method === "POST" && route === "/build-assemblies") {
      const session = await requireSession(request, deps);
      const body = await readJson(request);
      const target = body.target || {};
      if (![target.documentId, target.workspaceId, target.elementId].every((id) => isOnshapeId(id || ""))) {
        throw new HttpError(400, "Open the job Part Studio workspace, then build.");
      }
      if (body.refresh) {
        await dbOf(deps).cacheDelete(`job:${target.documentId}:${target.workspaceId}:${target.elementId}`);
        await dbOf(deps).cacheDelete(`elements:${target.documentId}:${target.workspaceId}`);
      }
      const result = await buildAssemblies(session, deps, {
        target,
        templates: body.templates && typeof body.templates === "object" ? body.templates : {},
        template: body.template === false ? false : body.template || null,
        dryRun: Boolean(body.dryRun),
      });
      return json(withCalls(deps, result), 200, cors);
    }
    if (request.method === "GET" && route === "/drawing-templates") {
      const session = await requireSession(request, deps);
      return json(withCalls(deps, await drawingTemplates(session, deps)), 200, cors);
    }
    return json({ error: "Not found." }, 404, cors);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unknown error";
    return json({ error: message, ...(error instanceof HttpError && error.extra ? { detail: error.extra } : {}) }, status, cors);
  }
}
