import { presetPackSize, presetsDocumentId, toolsDocumentId, DEFAULT_API_VERSION, LIVE_OAUTH_REDIRECT, PAGES_ORIGIN, TEST_OAUTH_REDIRECT } from "./constants.mjs";
import { isApproved, parseAllowlistEnv } from "./access.mjs";
import { decryptString, encryptString, randomToken, sha256Hex } from "./crypto-box.mjs";
import { createDb } from "./db.mjs";
import { microversionOf, parseEvalResult, parseSessionProfile, workspaceIdOf } from "./fs-parse.mjs";
import { HttpError } from "./http-error.mjs";
import {
  OAUTH_TOKEN,
  accessExpiryDate,
  apiVersion,
  assertOnshapeOrigin,
  authorizationCodeBody,
  buildAuthorizeUrl,
  documentPath,
  refreshTokenBody,
} from "./onshape-url.mjs";
import { handleInsert, handleLibrary, handlePublish, handleRegenerate, handleRevert, handleSave, handleWhy } from "./presets.mjs";

const STATE_TTL_MS = 10 * 60 * 1000;
const VERSION_LIST_TTL_MINUTES = 60;

export { HttpError };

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

function ttlMs(deps, name, minutes) {
  const value = Number(deps.env(name));
  return (Number.isFinite(value) && value >= 0 ? value : minutes) * 60 * 1000;
}

async function cached(deps, key, maxAgeMs, load) {
  const db = dbOf(deps);
  const row = await db.cacheGet(key);
  if (row?.payload && "value" in row.payload && row.updated_at && Date.now() - Date.parse(row.updated_at) < maxAgeMs) {
    return row.payload.value;
  }
  const value = await load();
  await db.cachePut(key, "ttl", { value });
  return value;
}

async function resolveWorkspace(session, deps, documentId) {
  const pinned = deps.env("PRESETS_WORKSPACE_ID") || deps.env("LIBRARY_WORKSPACE_ID");
  if (pinned && documentId === presetsDocumentId(deps.env)) return pinned;
  return cached(deps, `workspace:${documentId}`, 30 * 24 * 60 * 60 * 1000, async () => {
    const payload = await onshapeJson(
      session,
      deps,
      documentPath(session.server, version(deps), `/documents/d/${documentId}/workspaces`),
    );
    const id = workspaceIdOf(payload);
    if (!id) throw new HttpError(502, "Onshape did not return a workspace for the presets document.");
    return id;
  });
}

async function documentVersions(session, deps, documentId, { fresh = false } = {}) {
  const db = dbOf(deps);
  const key = `versions:${documentId}`;
  const saved = fresh ? null : await db.cacheGet(key);
  if (saved?.payload?.list && saved.updated_at && Date.now() - Date.parse(saved.updated_at) < ttlMs(deps, "VERSION_LIST_TTL_MINUTES", VERSION_LIST_TTL_MINUTES)) {
    return saved.payload.list;
  }
  const payload = await onshapeJson(session, deps, documentPath(session.server, version(deps), `/documents/d/${documentId}/versions`));
  const raw = Array.isArray(payload) ? payload : payload?.items || [];
  const list = raw
    .map((row) => ({ id: row.id, name: row.name || "", createdAt: row.createdAt || null }))
    .filter((row) => row.id)
    .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  await db.cachePut(key, "list", { list });
  return list;
}

async function versionElements(session, deps, documentId, versionId) {
  const db = dbOf(deps);
  const key = `version-elements:${documentId}:${versionId}`;
  const saved = await db.cacheGet(key);
  if (saved?.payload?.elements) return saved.payload.elements;
  const payload = await onshapeJson(
    session,
    deps,
    documentPath(session.server, version(deps), `/documents/d/${documentId}/v/${versionId}/elements`),
  );
  const elements = (Array.isArray(payload) ? payload : []).filter((row) => row.id).map((row) => ({
    id: row.id,
    name: row.name || "",
    microversionId: row.microversionId || null,
  }));
  await db.cachePut(key, versionId, { elements });
  return elements;
}

async function runScript(session, deps, where, script) {
  const payload = await onshapeJson(
    session,
    deps,
    documentPath(session.server, version(deps), `/partstudios/d/${where.documentId}/w/${where.workspaceId}/e/${where.elementId}/featurescript?rollbackBarIndex=-1`),
    { method: "POST", body: { script } },
  );
  return parseEvalResult(payload);
}

function withCalls(deps, body) {
  return { ...body, calls: Array.isArray(deps.apiCalls) ? deps.apiCalls.length : 0 };
}


const SAFE_ID = /^[A-Za-z0-9_-]{8,64}$/;

async function handlePartStudioFeatures(ctx, body) {
  const documentId = String(body?.documentId || "").trim();
  const workspaceId = String(body?.workspaceId || "").trim();
  const elementId = String(body?.elementId || "").trim();
  const wvm = String(body?.workspaceOrVersion || "w").trim();
  if (!SAFE_ID.test(documentId) || !SAFE_ID.test(workspaceId) || !SAFE_ID.test(elementId)) {
    throw new HttpError(400, "documentId, workspaceId, and elementId are required.");
  }
  if (!["w", "v", "m"].includes(wvm)) {
    throw new HttpError(400, "workspaceOrVersion must be w, v, or m.");
  }
  const payload = await ctx.onshapeJson(
    `/partstudios/d/${documentId}/${wvm}/${workspaceId}/e/${elementId}/features?rollbackBarIndex=-1&noSketchGeometry=false`,
  );
  return {
    features: Array.isArray(payload?.features) ? payload.features : [],
    sourceMicroversion: payload?.sourceMicroversion || null,
    serializationVersion: payload?.serializationVersion || null,
  };
}

function makeCtx(session, deps) {
  return {
    session,
    deps,
    db: dbOf(deps),
    now: deps.now ? deps.now() : new Date(),
    approved: () => approved(session, deps),
    presetsDocumentId: () => presetsDocumentId(deps.env),
    toolsDocumentId: () => toolsDocumentId(deps.env),
    packSize: () => presetPackSize(deps.env),
    workspaceId: (documentId) => resolveWorkspace(session, deps, documentId),
    documentVersions: (documentId, options) => documentVersions(session, deps, documentId, options),
    versionElements: (documentId, versionId) => versionElements(session, deps, documentId, versionId),
    runScript: (where, script) => runScript(session, deps, where, script),
    onshapeJson: (suffix, options) => onshapeJson(session, deps, documentPath(session.server, version(deps), suffix), options),
  };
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
    if (request.method === "GET" && route === "/library") {
      const session = await requireSession(request, deps);
      return json(withCalls(deps, await handleLibrary(makeCtx(session, deps))), 200, cors);
    }
    if (request.method === "POST" && route === "/insert") {
      const session = await requireSession(request, deps);
      const body = await readJson(request);
      return json(withCalls(deps, await handleInsert(makeCtx(session, deps), body)), 200, cors);
    }
    if (request.method === "POST" && route === "/preset/save") {
      const session = await requireSession(request, deps);
      const body = await readJson(request);
      return json(withCalls(deps, await handleSave(makeCtx(session, deps), body)), 200, cors);
    }
    if (request.method === "POST" && route === "/preset/publish") {
      const session = await requireSession(request, deps);
      return json(withCalls(deps, await handlePublish(makeCtx(session, deps))), 200, cors);
    }
    if (request.method === "POST" && route === "/preset/regenerate") {
      const session = await requireSession(request, deps);
      const body = await readJson(request);
      return json(withCalls(deps, await handleRegenerate(makeCtx(session, deps), body)), 200, cors);
    }
    if (request.method === "POST" && route === "/preset/revert") {
      const session = await requireSession(request, deps);
      const body = await readJson(request);
      return json(withCalls(deps, await handleRevert(makeCtx(session, deps), body)), 200, cors);
    }
    if (request.method === "POST" && route === "/partstudio/features") {
      const session = await requireSession(request, deps);
      const body = await readJson(request);
      return json(withCalls(deps, await handlePartStudioFeatures(makeCtx(session, deps), body)), 200, cors);
    }
    if (request.method === "POST" && route === "/preset/why") {
      const session = await requireSession(request, deps);
      const body = await readJson(request);
      return json(withCalls(deps, await handleWhy(makeCtx(session, deps), body)), 200, cors);
    }
    return json({ error: "Not found." }, 404, cors);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unknown error";
    return json({
      error: message,
      calls: Array.isArray(deps.apiCalls) ? deps.apiCalls.length : 0,
      ...(error instanceof HttpError && error.extra ? { detail: error.extra } : {}),
    }, status, cors);
  }
}
