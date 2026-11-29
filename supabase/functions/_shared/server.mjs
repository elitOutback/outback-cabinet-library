import { DEFAULT_API_VERSION, DEFAULT_LIBRARY_DOCUMENT_ID, LIVE_OAUTH_REDIRECT, PAGES_ORIGIN, TEST_OAUTH_REDIRECT } from "./constants.mjs";
import { assertSaveTarget, isApproved, parseAllowlistEnv } from "./access.mjs";
import { cacheIsFresh, thumbnailIsFresh } from "./cache-policy.mjs";
import { decryptString, encryptString, randomToken, sha256Hex } from "./crypto-box.mjs";
import { createDb } from "./db.mjs";
import { groupCabinets, planInsert, planSave, remapIds } from "./feature-copy.mjs";
import {
  PLANE_SCRIPT,
  VERTEX_SCRIPT,
  matchPartThumbnail,
  microversionOf,
  parseSessionProfile,
  planeFacesFromEval,
  pointFromEval,
  thumbnailHref,
  workspaceIdOf,
} from "./fs-parse.mjs";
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
import { pickLatestVersion } from "./tool-version.mjs";

const TOOL_VERSION_TTL_MS = 6 * 60 * 60 * 1000;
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

function libraryDocumentId(env) {
  return env("LIBRARY_DOCUMENT_ID") || DEFAULT_LIBRARY_DOCUMENT_ID;
}

function toolsDocumentId(env) {
  return env("TOOLS_DOCUMENT_ID") || libraryDocumentId(env);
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

function cacheKey(documentId, workspaceId) {
  return `library:${documentId}:${workspaceId}`;
}

async function resolveWorkspace(session, deps, documentId) {
  const configured = deps.env("LIBRARY_WORKSPACE_ID");
  if (configured && documentId === libraryDocumentId(deps)) return configured;
  const payload = await onshapeJson(
    session,
    deps,
    documentPath(session.server, version(deps), `/documents/d/${documentId}/workspaces`),
  );
  const id = workspaceIdOf(payload);
  if (!id) throw new HttpError(502, "Onshape did not return a workspace id for the library document.");
  return id;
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

async function loadLibrary(session, deps, { refresh = false } = {}) {
  const documentId = libraryDocumentId(deps);
  if (!isOnshapeId(documentId)) throw new HttpError(500, "LIBRARY_DOCUMENT_ID is not a 24-character Onshape id.");
  const workspaceId = await resolveWorkspace(session, deps, documentId);
  const key = cacheKey(documentId, workspaceId);
  const db = dbOf(deps);
  const microversion = await currentMicroversion(session, deps, documentId, workspaceId);
  const cached = await db.cacheGet(key);
  if (!refresh && cacheIsFresh(cached, microversion)) {
    return { ...cached.payload, documentId, workspaceId, microversion, fromCache: true };
  }
  const elements = await onshapeJson(
    session,
    deps,
    documentPath(session.server, version(deps), `/documents/d/${documentId}/w/${workspaceId}/elements`),
  );
  const featuresByElementId = {};
  const list = Array.isArray(elements) ? elements : [];
  for (const element of list) {
    const type = String(element.elementType || element.type || "").toUpperCase();
    if (type !== "PARTSTUDIO") continue;
    const elementId = element.id || element.elementId;
    const featuresPayload = await onshapeJson(
      session,
      deps,
      documentPath(
        session.server,
        version(deps),
        `/partstudios/d/${documentId}/w/${workspaceId}/e/${elementId}/features?rollbackBarIndex=-1&includeGeometryIds=true&noSketchGeometry=false`,
      ),
    );
    featuresByElementId[elementId] = featuresPayload?.features || [];
  }
  const built = buildLibraryPayload({ elements: list, featuresByElementId });
  const payload = { ...built, documentId, workspaceId, microversion };
  await db.cachePut(key, microversion, payload);
  return { ...payload, fromCache: false };
}

async function toolContext(session, deps) {
  const documentId = toolsDocumentId(deps);
  const db = dbOf(deps);
  const key = `tools-version:${documentId}`;
  const cached = await db.cacheGet(key);
  if (cached?.payload?.microversion && cached.updated_at && Date.now() - Date.parse(cached.updated_at) < TOOL_VERSION_TTL_MS) {
    return cached.payload;
  }
  const workspaceId = documentId === libraryDocumentId(deps)
    ? await resolveWorkspace(session, deps, documentId)
    : workspaceIdOf(await onshapeJson(session, deps, documentPath(session.server, version(deps), `/documents/d/${documentId}/workspaces`)));
  const versions = await onshapeJson(
    session,
    deps,
    documentPath(session.server, version(deps), `/documents/d/${documentId}/versions?offset=0&limit=0`),
  );
  const latest = pickLatestVersion(versions);
  const elements = workspaceId
    ? await onshapeJson(session, deps, documentPath(session.server, version(deps), `/documents/d/${documentId}/w/${workspaceId}/elements`))
    : [];
  const elementIds = (Array.isArray(elements) ? elements : [])
    .filter((element) => String(element.elementType || element.type).toUpperCase() === "FEATURESTUDIO")
    .map((element) => element.id || element.elementId)
    .filter(Boolean);
  const payload = {
    documentId,
    versionId: latest?.id || null,
    versionName: latest?.name || null,
    microversion: latest?.microversion || null,
    elementIds,
  };
  await db.cachePut(key, payload.microversion || "none", payload);
  return payload;
}

async function evalPlaneFaces(session, deps, documentId, workspaceId, elementId) {
  const payload = await onshapeJson(
    session,
    deps,
    documentPath(
      session.server,
      version(deps),
      `/partstudios/d/${documentId}/w/${workspaceId}/e/${elementId}/featurescript?rollbackBarIndex=-1`,
    ),
    { method: "POST", body: { script: PLANE_SCRIPT } },
  );
  return planeFacesFromEval(payload) || {};
}

async function libraryPlaneFaces(session, deps, library, elementId) {
  const category = findCategory(library, elementId);
  if (!category) return {};
  if (category.planeFaces) return category.planeFaces;
  const faces = await evalPlaneFaces(session, deps, library.documentId, library.workspaceId, elementId);
  category.planeFaces = faces;
  await dbOf(deps).cachePut(cacheKey(library.documentId, library.workspaceId), library.microversion, {
    categories: library.categories,
    toolStudios: library.toolStudios,
    documentId: library.documentId,
    workspaceId: library.workspaceId,
    microversion: library.microversion,
  });
  return faces;
}

function planeNameForSketch(sketch, faces) {
  const ids = sketch?.parameters?.find((param) => param.parameterId === "sketchPlane")?.queries?.[0]?.deterministicIds || [];
  const faceId = ids[0];
  if (!faceId || !faces) return null;
  return Object.entries(faces).find(([, id]) => id === faceId)?.[0] || null;
}

async function postFeatureList(session, deps, target, calls, { retryStamp = false } = {}) {
  const pending = calls.map((call) => structuredClone(call));
  const posted = [];
  const warnings = [];
  for (let index = 0; index < pending.length; index += 1) {
    const path = documentPath(
      session.server,
      version(deps),
      `/partstudios/d/${target.documentId}/w/${target.workspaceId}/e/${target.elementId}/features`,
    );
    let response = await onshape(session, deps, path, { method: "POST", body: pending[index] });
    let text = await response.text();
    if (!response.ok && retryStamp && index === 0) {
      const feature = pending[index].feature;
      const before = feature?.parameters?.length || 0;
      if (feature?.parameters) {
        feature.parameters = feature.parameters.filter((param) => param.parameterId !== "outbackToolStamp");
      }
      if ((feature?.parameters?.length || 0) !== before) {
        response = await onshape(session, deps, path, { method: "POST", body: pending[index] });
        text = await response.text();
        if (response.ok) {
          warnings.push("Onshape rejected the tool-version note on the sketch. The cabinet was saved without that note. The feature namespaces are still the version record.");
        }
      }
    }
    if (!response.ok) {
      throw new HttpError(502, `Onshape rejected feature ${index + 1} (${pending[index].feature?.name || "unnamed"}): ${text.slice(0, 400)}`, {
        posted,
        warnings,
      });
    }
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    const sentId = pending[index].feature?.featureId;
    const returnedId = payload?.feature?.featureId || payload?.featureId || null;
    if (returnedId && sentId && returnedId !== sentId) {
      const map = new Map([[sentId, returnedId]]);
      for (let next = index + 1; next < pending.length; next += 1) {
        pending[next].feature = remapIds(pending[next].feature, map);
      }
      warnings.push(`Onshape assigned a new id for ${pending[index].feature?.name || sentId}. Later features were pointed at it.`);
    }
    posted.push(returnedId || sentId);
  }
  return { posted, warnings };
}

async function handleThumbnail(request, session, deps) {
  const url = new URL(request.url);
  const elementId = url.searchParams.get("elementId");
  const cabinetId = url.searchParams.get("cabinetId");
  if (!isOnshapeId(elementId || "") || !cabinetId) throw new HttpError(400, "elementId and cabinetId are required.");
  const library = await loadLibrary(session, deps, { refresh: false });
  const category = findCategory(library, elementId);
  const cabinet = findCabinet(category, cabinetId);
  if (!cabinet) throw new HttpError(404, "That cabinet is not in the cached library.");
  const db = dbOf(deps);
  const partKey = `thumb:${library.documentId}:${elementId}:${cabinetId}`;
  const elementKey = `thumb:${library.documentId}:${elementId}:element`;
  const cachedPart = await db.thumbnailGet(partKey);
  if (thumbnailIsFresh(cachedPart, library.microversion)) {
    return { contentType: cachedPart.content_type, base64: cachedPart.content_base64, scope: "part" };
  }
  if (!category.parts) {
    try {
      const parts = await onshapeJson(
        session,
        deps,
        documentPath(
          session.server,
          version(deps),
          `/parts/d/${library.documentId}/w/${library.workspaceId}/e/${elementId}?withThumbnails=true&includePropertyDefaults=false`,
        ),
      );
      category.parts = Array.isArray(parts) ? parts : [];
      await db.cachePut(cacheKey(library.documentId, library.workspaceId), library.microversion, library);
    } catch {
      category.parts = [];
    }
  }
  const part = matchPartThumbnail(category.parts, cabinet.name);
  const href = thumbnailHref(part);
  if (href) {
    const image = await onshape(session, deps, href, { accept: "image/png,image/jpeg,*/*" });
    if (image.ok) {
      const bytes = new Uint8Array(await image.arrayBuffer());
      const base64 = encodeBase64(bytes);
      const contentType = image.headers.get("content-type") || "image/png";
      await db.thumbnailPut({
        cache_key: partKey,
        microversion: library.microversion,
        content_type: contentType,
        content_base64: base64,
      });
      return { contentType, base64, scope: "part" };
    }
  }
  const cachedElement = await db.thumbnailGet(elementKey);
  if (thumbnailIsFresh(cachedElement, library.microversion)) {
    return { contentType: cachedElement.content_type, base64: cachedElement.content_base64, scope: "element" };
  }
  const image = await fetchElementThumbnail(session, deps, library, elementId);
  const bytes = new Uint8Array(await image.arrayBuffer());
  const base64 = encodeBase64(bytes);
  const contentType = image.headers.get("content-type") || "image/png";
  await db.thumbnailPut({
    cache_key: elementKey,
    microversion: library.microversion,
    content_type: contentType,
    content_base64: base64,
  });
  return { contentType, base64, scope: "element" };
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

function encodeBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export async function handleRequest(request, deps) {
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
        const refresh = new URL(request.url).searchParams.get("refresh") === "1";
        const library = await loadLibrary(session, deps, { refresh });
        return json(publicLibrary(library), 200, cors);
      }
      if (route === "/library/thumbnail") {
        return json(await handleThumbnail(request, session, deps), 200, cors);
      }
      const url = new URL(request.url);
      const documentId = url.searchParams.get("documentId");
      const workspaceId = url.searchParams.get("workspaceId");
      const elementId = url.searchParams.get("elementId");
      if (![documentId, workspaceId, elementId].every((id) => isOnshapeId(id || ""))) {
        throw new HttpError(400, "documentId, workspaceId, and elementId are required.");
      }
      const featuresPayload = await onshapeJson(
        session,
        deps,
        documentPath(
          session.server,
          version(deps),
          `/partstudios/d/${documentId}/w/${workspaceId}/e/${elementId}/features?rollbackBarIndex=-1&includeGeometryIds=true&noSketchGeometry=false`,
        ),
      );
      return json(publicJob(featuresPayload?.features || []), 200, cors);
    }
    if (request.method === "POST" && route === "/insert") {
      const session = await requireSession(request, deps);
      if (!(await approved(session, deps))) {
        throw new HttpError(403, "Your Onshape user can browse the library. Saving and inserting are limited to the Outback allow list.");
      }
      const body = await readJson(request);
      const target = body.target || {};
      if (![target.documentId, target.workspaceId, target.elementId].every((id) => isOnshapeId(id || ""))) {
        throw new HttpError(400, "Open a Part Studio workspace before inserting.");
      }
      if (body.workspaceOrVersion === "v") {
        throw new HttpError(400, "This tab is a version. Versions cannot be edited. Switch to a workspace.");
      }
      const library = await loadLibrary(session, deps, { refresh: false });
      const category = findCategory(library, body.libraryElementId);
      const cabinet = findCabinet(category, body.cabinetId);
      if (!cabinet) throw new HttpError(404, "That cabinet is not in the library cache. Refresh the library and try again.");
      const targetFeatures = await onshapeJson(
        session,
        deps,
        documentPath(
          session.server,
          version(deps),
          `/partstudios/d/${target.documentId}/w/${target.workspaceId}/e/${target.elementId}/features?rollbackBarIndex=-1&includeGeometryIds=true&noSketchGeometry=false`,
        ),
      );
      const targetGrouped = groupCabinets(targetFeatures?.features || []);
      let tools = { elementIds: [], microversion: null, versionName: null };
      let sourceFaces = {};
      let targetFaces = {};
      const extraWarnings = [];
      try {
        tools = await toolContext(session, deps);
      } catch (error) {
        extraWarnings.push(error instanceof Error ? error.message : "tool version lookup failed");
      }
      try {
        sourceFaces = await libraryPlaneFaces(session, deps, library, category.elementId);
        targetFaces = target.documentId === library.documentId && target.elementId === category.elementId
          ? sourceFaces
          : await evalPlaneFaces(session, deps, target.documentId, target.workspaceId, target.elementId);
      } catch (error) {
        extraWarnings.push(`Sketch plane was not resolved (${error instanceof Error ? error.message : "plane lookup failed"}). The cabinet is inserted without moving the base sketch.`);
      }
      const sketch = cabinet.features.find((feature) => feature.featureType === "newSketch" || /Sketch/i.test(feature.btType || ""));
      const planeName = planeNameForSketch(sketch, sourceFaces);
      const planeFaceId = planeName ? targetFaces?.[planeName] : null;
      let worldPoint = null;
      if (body.anchorSelectionId) {
        const evalPayload = await onshapeJson(
          session,
          deps,
          documentPath(
            session.server,
            version(deps),
            `/partstudios/d/${target.documentId}/w/${target.workspaceId}/e/${target.elementId}/featurescript?rollbackBarIndex=-1`,
          ),
          {
            method: "POST",
            body: { script: VERTEX_SCRIPT, queries: { picked: [body.anchorSelectionId] } },
          },
        );
        worldPoint = pointFromEval(evalPayload);
        if (!worldPoint) {
          throw new HttpError(502, "The placement point did not come back as x, y, z. See docs/ASSUMPTIONS.md.", {
            evalType: evalPayload?.result?.btType || null,
          });
        }
      }
      const plan = planInsert({
        cabinetFeatures: cabinet.features,
        libraryJobSettingsId: category.jobSettingsFeatureId,
        targetJobSettingsId: targetGrouped.jobSettingsFeatureId,
        room: body.room,
        planeName,
        planeFaceId,
        worldPoint,
        toolElementIds: tools.elementIds,
        nextMicroversion: deps.env("RETARGET_TOOLS") === "false" ? null : tools.microversion,
        retargetTools: deps.env("RETARGET_TOOLS") !== "false",
      });
      if (!plan.ok) throw new HttpError(400, plan.error);
      plan.warnings.push(...extraWarnings);
      if (body.dryRun) {
        return json({
          dryRun: true,
          featureCount: plan.features.length,
          warnings: plan.warnings,
          toolChanges: plan.toolChanges,
          placement: plan.placement,
          toolVersion: { name: tools.versionName, microversion: tools.microversion },
        }, 200, cors);
      }
      const result = await postFeatureList(session, deps, target, plan.calls);
      return json({
        ok: true,
        featureIds: result.posted,
        warnings: [...plan.warnings, ...result.warnings],
        toolChanges: plan.toolChanges,
        placement: plan.placement,
        toolVersion: { name: tools.versionName, microversion: tools.microversion },
      }, 200, cors);
    }
    if (request.method === "POST" && route === "/save") {
      const session = await requireSession(request, deps);
      if (!(await approved(session, deps))) {
        throw new HttpError(403, "Your Onshape user can browse the library. Saving is limited to the Outback allow list.");
      }
      const body = await readJson(request);
      const source = body.source || {};
      if (![source.documentId, source.workspaceId, source.elementId].every((id) => isOnshapeId(id || ""))) {
        throw new HttpError(400, "Open the job Part Studio you want to save from.");
      }
      if (!isOnshapeId(body.targetElementId || "")) throw new HttpError(400, "Choose a library tab.");
      const library = await loadLibrary(session, deps, { refresh: false });
      const category = findCategory(library, body.targetElementId);
      if (!category) throw new HttpError(404, "That library tab is not in the cache. Refresh and try again.");
      const guard = assertSaveTarget({ channel: channelOf(request), categoryName: category.name });
      if (!guard.ok) throw new HttpError(403, guard.error);
      const sourceFeatures = await onshapeJson(
        session,
        deps,
        documentPath(
          session.server,
          version(deps),
          `/partstudios/d/${source.documentId}/w/${source.workspaceId}/e/${source.elementId}/features?rollbackBarIndex=-1&includeGeometryIds=true&noSketchGeometry=false`,
        ),
      );
      const grouped = groupCabinets(sourceFeatures?.features || []);
      const cabinet = grouped.cabinets.find((item) => item.id === body.cabinetId);
      if (!cabinet) throw new HttpError(404, "That cabinet was not found in the open Part Studio.");
      const plan = planSave({
        cabinetFeatures: cabinet.features,
        selectedFeatureIds: body.featureIds,
        keepStyleKeys: body.styleKeys,
        sourceJobSettingsId: grouped.jobSettingsFeatureId,
        libraryJobSettingsId: category.jobSettingsFeatureId,
        name: body.name,
        savedAt: new Date().toISOString(),
      });
      if (!plan.ok) throw new HttpError(400, plan.error);
      if (!category.jobSettingsFeatureId) {
        plan.warnings = ["This library tab has no Job Settings feature. The copy still points at the job's Job Settings until you add one on the tab."];
      }
      const result = await postFeatureList(
        session,
        deps,
        { documentId: library.documentId, workspaceId: library.workspaceId, elementId: category.elementId },
        plan.calls,
        { retryStamp: true },
      );
      await dbOf(deps).cacheDelete(cacheKey(library.documentId, library.workspaceId));
      return json({
        ok: true,
        featureIds: result.posted,
        warnings: [...(plan.warnings || []), ...result.warnings],
        toolStamp: plan.toolStamp,
        category: category.name,
      }, 200, cors);
    }
    return json({ error: "Not found." }, 404, cors);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unknown error";
    return json({ error: message, ...(error instanceof HttpError && error.extra ? { detail: error.extra } : {}) }, status, cors);
  }
}
