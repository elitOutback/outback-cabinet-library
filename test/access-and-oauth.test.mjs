import assert from "node:assert/strict";
import test from "node:test";
import { assertSaveTarget, isApproved, parseAllowlistEnv } from "../supabase/functions/_shared/access.mjs";
import { cacheIsFresh } from "../supabase/functions/_shared/cache-policy.mjs";
import { decryptString, encryptString } from "../supabase/functions/_shared/crypto-box.mjs";
import { DEFAULT_PRESETS_DOCUMENT_ID, LIVE_OAUTH_REDIRECT, LIVE_PANEL_URL, TEST_OAUTH_REDIRECT, TEST_PANEL_URL, panelActionUrl } from "../supabase/functions/_shared/constants.mjs";
import { firstString } from "../supabase/functions/_shared/fs-parse.mjs";
import {
  accessExpiryDate,
  assertOnshapeOrigin,
  authorizationCodeBody,
  buildAuthorizeUrl,
  refreshTokenBody,
} from "../supabase/functions/_shared/onshape-url.mjs";

test("allow list matches email or Onshape user id", () => {
  const rows = [{ email: "Eli@Outback.example", onshape_user_id: null }];
  assert.equal(isApproved({ email: "eli@outback.example" }, rows), true);
  assert.equal(isApproved({ email: "guest@example.com" }, rows), false);
  assert.equal(isApproved({ id: "abc" }, [], parseAllowlistEnv("abc, guest@example.com")), true);
});

test("saves land in the presets document", () => {
  const id = DEFAULT_PRESETS_DOCUMENT_ID;
  assert.equal(assertSaveTarget({ documentId: id, presetsDocumentId: id }).ok, true);
  assert.equal(assertSaveTarget({ documentId: "aaaaaaaaaaaaaaaaaaaaaaaa", presetsDocumentId: id }).ok, false);
  assert.equal(assertSaveTarget({ presetsDocumentId: id }).ok, true);
});

test("cache is fresh only for the same microversion", () => {
  assert.equal(cacheIsFresh({ microversion: "m1", payload: {} }, "m1"), true);
  assert.equal(cacheIsFresh({ microversion: "m1", payload: {} }, "m2"), false);
  assert.equal(cacheIsFresh(null, "m1"), false);
});

test("oauth bodies are form encoded and the authorize URL does not invent a scope", () => {
  const refresh = refreshTokenBody({ refreshToken: "a+b/c=", clientId: "id", clientSecret: "secret" });
  assert.match(refresh, /^grant_type=refresh_token&/);
  assert.match(refresh, /refresh_token=a%2Bb%2Fc%3D/);
  const code = authorizationCodeBody({
    code: "xyz",
    clientId: "id",
    clientSecret: "secret",
    redirectUri: LIVE_OAUTH_REDIRECT,
  });
  assert.match(code, /grant_type=authorization_code/);
  assert.match(code, /redirect_uri=/);
  const url = new URL(buildAuthorizeUrl({
    clientId: "id",
    redirectUri: LIVE_OAUTH_REDIRECT,
    state: "state",
    companyId: "company123",
  }));
  assert.equal(url.origin, "https://oauth.onshape.com");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("company_id"), "company123");
  assert.equal(url.searchParams.get("scope"), null);
  const standard = new URL(buildAuthorizeUrl({
    clientId: "id",
    redirectUri: TEST_OAUTH_REDIRECT,
    state: "state",
    companyId: "cad",
  }));
  assert.equal(standard.searchParams.get("company_id"), null);
});

test("access token lifetime defaults to 60 minutes when expires_in is absent", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const expiry = accessExpiryDate({}, now);
  assert.equal(expiry.toISOString(), "2026-11-29T12:59:00.000Z");
});

test("only onshape.com https origins are accepted", () => {
  assert.equal(assertOnshapeOrigin("https://cad.onshape.com"), "https://cad.onshape.com");
  assert.equal(assertOnshapeOrigin("https://outback.onshape.com/app"), "https://outback.onshape.com");
  assert.throws(() => assertOnshapeOrigin("https://evil.example"));
  assert.throws(() => assertOnshapeOrigin("http://cad.onshape.com"));
});

test("panel and redirect URLs stay on the GitHub Pages paths", () => {
  assert.equal(LIVE_PANEL_URL, "https://elitoutback.github.io/outback-cabinet-library/");
  assert.equal(TEST_PANEL_URL, "https://elitoutback.github.io/outback-cabinet-library/test/");
  assert.equal(LIVE_OAUTH_REDIRECT, "https://elitoutback.github.io/outback-cabinet-library/oauth/callback.html");
  assert.match(panelActionUrl(LIVE_PANEL_URL), /documentId=\{\$documentId\}/);
  assert.match(panelActionUrl(TEST_PANEL_URL), /workspaceOrVersion=\{\$workspaceOrVersion\}/);
});

test("tokens round-trip through AES-GCM", async () => {
  const secret = "test-encryption-secret";
  const packed = await encryptString(secret, "refresh-token");
  assert.equal(await decryptString(secret, packed), "refresh-token");
  await assert.rejects(() => decryptString("other-secret", packed));
});

test("feature script eval wrappers unwrap the documented string array", () => {
  const payload = {
    result: {
      btType: "BTFeatureScriptEvalResponse-1859",
      value: {
        btType: "com.belmonttech.serialize.fsvalue.BTFSValueArray",
        value: [{ btType: "com.belmonttech.serialize.fsvalue.BTFSValueString", value: "JCC" }],
      },
    },
  };
  assert.equal(firstString({
    btType: "BTFeatureScriptEvalResponse-1859",
    result: payload.result.value,
  }), "JCC");
});
