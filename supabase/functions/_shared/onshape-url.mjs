/**
 * Host check for the `server` query parameter Onshape appends to the panel.
 * The API intro says enterprise calls go to companyName.onshape.com and
 * other calls go to cad.onshape.com.
 * https://onshape-public.github.io/docs/api-intro/
 */

const ONSHAPE_HOST = /(^|\.)onshape\.com$/i;

export function assertOnshapeOrigin(server) {
  const fallback = "https://cad.onshape.com";
  if (!server) return fallback;
  let url;
  try {
    url = new URL(server);
  } catch {
    throw new Error("Onshape server URL is not valid.");
  }
  if (url.protocol !== "https:") {
    throw new Error("Onshape server URL must be https.");
  }
  if (!ONSHAPE_HOST.test(url.hostname)) {
    throw new Error("Onshape server host is not an onshape.com host.");
  }
  return url.origin;
}

export function apiVersion(envValue) {
  const raw = (envValue || "v10").trim();
  if (!/^v\d+$/.test(raw)) {
    throw new Error("ONSHAPE_API_VERSION must look like v10.");
  }
  return raw;
}

export function documentPath(origin, version, suffix) {
  return `${origin}/api/${version}${suffix}`;
}

/** OAuth endpoints from the Onshape OAuth guide. */
export const OAUTH_AUTHORIZE = "https://oauth.onshape.com/oauth/authorize";
export const OAUTH_TOKEN = "https://oauth.onshape.com/oauth/token";

/**
 * Build the authorize URL. Scope is not a documented query parameter on
 * Onshape's authorize URL; permissions are chosen when the OAuth app is
 * registered. company_id is documented for enterprise data.
 * https://onshape-public.github.io/docs/auth/oauth/
 */
export function buildAuthorizeUrl({ clientId, redirectUri, state, companyId }) {
  const url = new URL(OAUTH_AUTHORIZE);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  if (companyId && companyId !== "cad") {
    url.searchParams.set("company_id", companyId);
  }
  return url.toString();
}

/**
 * Token exchange body. The OAuth guide says redirect_uri must be repeated
 * on the token POST when it was sent to authorize, and values must be
 * URL-encoded.
 */
export function authorizationCodeBody({ code, clientId, clientSecret, redirectUri }) {
  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", code);
  body.set("client_id", clientId);
  body.set("client_secret", clientSecret);
  body.set("redirect_uri", redirectUri);
  return body.toString();
}

/** Refresh body from the OAuth guide, section "Refresh the token". */
export function refreshTokenBody({ refreshToken, clientId, clientSecret }) {
  const body = new URLSearchParams();
  body.set("grant_type", "refresh_token");
  body.set("refresh_token", refreshToken);
  body.set("client_id", clientId);
  body.set("client_secret", clientSecret);
  return body.toString();
}

/**
 * Access tokens last 60 minutes per the OAuth guide. Use expires_in when
 * Onshape sends it; otherwise fall back to 60 minutes.
 */
export function accessExpiryDate(tokenJson, now = Date.now()) {
  const seconds = Number(tokenJson?.expires_in);
  const lifetime = Number.isFinite(seconds) && seconds > 0 ? seconds : 60 * 60;
  const skew = 60;
  return new Date(now + Math.max(30, lifetime - skew) * 1000);
}

export function isOnshapeId(value) {
  return typeof value === "string" && /^[0-9a-f]{24}$/i.test(value);
}
