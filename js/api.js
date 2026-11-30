const SESSION_KEY = "outback.session";

export function config() {
  return window.OUTBACK_CONFIG || null;
}

export function channel() {
  const cfg = config();
  if (cfg?.channel === "test" || location.pathname.includes("/outback-cabinet-library/test/")) return "test";
  return "live";
}

export function sessionToken() {
  return localStorage.getItem(SESSION_KEY) || "";
}

export function setSessionToken(token) {
  if (token) localStorage.setItem(SESSION_KEY, token);
  else localStorage.removeItem(SESSION_KEY);
}

async function request(path, { method = "GET", body } = {}) {
  const cfg = config();
  if (!cfg?.supabaseUrl || !cfg?.supabaseAnonKey) {
    throw new Error("Panel config is missing. GitHub Actions has to write config.js from the Supabase secrets.");
  }
  const headers = {
    apikey: cfg.supabaseAnonKey,
    authorization: `Bearer ${cfg.supabaseAnonKey}`,
    "x-outback-channel": channel(),
  };
  const token = sessionToken();
  if (token) headers["x-outback-session"] = token;
  if (body != null) headers["content-type"] = "application/json";
  const response = await fetch(`${cfg.supabaseUrl}/functions/v1/api${path}`, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: text.slice(0, 300) };
    }
  }
  if (!response.ok) {
    const error = new Error(payload?.error || `Request failed (${response.status}).`);
    error.payload = payload;
    error.status = response.status;
    throw error;
  }
  return payload;
}

export const api = {
  startSignIn(returnTo, ctx) {
    const params = new URLSearchParams({
      return_to: returnTo,
      server: ctx.server || "https://cad.onshape.com",
    });
    if (ctx.companyId) params.set("company_id", ctx.companyId);
    return request(`/oauth/start?${params.toString()}`);
  },
  exchange(code, state) {
    return request("/oauth/exchange", { method: "POST", body: { code, state } });
  },
  session() {
    return request("/session");
  },
  signOut() {
    return request("/session", { method: "DELETE" });
  },
  library(refresh = false, documentId) {
    const params = new URLSearchParams();
    if (refresh) params.set("refresh", "1");
    if (documentId) params.set("documentId", documentId);
    const query = params.toString();
    return request(`/library${query ? `?${query}` : ""}`);
  },
  thumbnail(elementId, cabinetId, documentId) {
    const params = new URLSearchParams({ elementId, cabinetId });
    if (documentId) params.set("documentId", documentId);
    return request(`/library/thumbnail?${params.toString()}`);
  },
  drawingTemplates() {
    return request("/drawing-templates");
  },
  job(ctx) {
    const params = new URLSearchParams({
      documentId: ctx.documentId,
      workspaceId: ctx.workspaceId,
      elementId: ctx.elementId,
    });
    return request(`/job?${params.toString()}`);
  },
  buildAssemblies(body) {
    return request("/build-assemblies", { method: "POST", body });
  },
  insert(body) {
    return request("/insert", { method: "POST", body });
  },
  save(body) {
    return request("/save", { method: "POST", body });
  },
  updateTools(dryRun) {
    return request("/library/update-tools", { method: "POST", body: { dryRun } });
  },
};
