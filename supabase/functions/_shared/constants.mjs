/**
 * Where preset pack tabs live. The same document as the old library.
 * Workspace is resolved at runtime. Override with PRESETS_DOCUMENT_ID
 * (LIBRARY_DOCUMENT_ID still works, for the old secret name).
 */
export const DEFAULT_PRESETS_DOCUMENT_ID = "ffb2d7d79c6f1acfbfdcffac";
export const DEFAULT_LIBRARY_DOCUMENT_ID = DEFAULT_PRESETS_DOCUMENT_ID;

/**
 * Custom Cabinet Tool. Every preset imports a saved version of this document.
 * Override with TOOLS_DOCUMENT_ID.
 */
export const DEFAULT_TOOLS_DOCUMENT_ID = "52b729297d7bedfdf422e4c7";

/** Presets written into one Feature Studio tab before the next pack starts. */
export const DEFAULT_PRESET_PACK_SIZE = 5;

/**
 * Shop Preset Maker core (preset_core.js) at brief time, Dec 8 2026.
 * scripts/sync-preset-core.mjs is how that file gets into this repo.
 * Save and insert refuse to call Onshape until the vendored copy matches.
 */
export const SHOP_PRESET_CORE_SHA256 = "c0d3ca916aff63c01e7a96b304f01d1c157b4b829ce62bb29501beb59ec36b37";
export const SHOP_PRESET_TABLES_SHA256 = "4767d3b288e026e91bea2e934300dc02ed73f4acb88842e48047959194abff33";

export function presetsDocumentId(env) {
  const read = typeof env === "function" ? env : () => "";
  return read("PRESETS_DOCUMENT_ID") || read("LIBRARY_DOCUMENT_ID") || DEFAULT_PRESETS_DOCUMENT_ID;
}

export function toolsDocumentId(env) {
  const read = typeof env === "function" ? env : () => "";
  return read("TOOLS_DOCUMENT_ID") || DEFAULT_TOOLS_DOCUMENT_ID;
}

export function presetPackSize(env) {
  const read = typeof env === "function" ? env : () => "";
  const value = Number(read("PRESET_PACK_SIZE"));
  if (Number.isFinite(value) && value >= 1) return Math.floor(value);
  return DEFAULT_PRESET_PACK_SIZE;
}

/** Documented default API version used by the current documents guide. */
export const DEFAULT_API_VERSION = "v10";

export const PAGES_ORIGIN = "https://elitoutback.github.io";
export const LIVE_PANEL_PATH = "/outback-cabinet-library/";
export const TEST_PANEL_PATH = "/outback-cabinet-library/test/";

export const LIVE_OAUTH_REDIRECT =
  "https://elitoutback.github.io/outback-cabinet-library/oauth/callback.html";
export const TEST_OAUTH_REDIRECT =
  "https://elitoutback.github.io/outback-cabinet-library/test/oauth/callback.html";

/**
 * Action URL registered on the Element right panel extension.
 * Placeholders are the ones documented for that location.
 * https://onshape-public.github.io/docs/app-dev/extensions/
 */
export function panelActionUrl(base) {
  const trimmed = base.endsWith("/") ? base : `${base}/`;
  return (
    `${trimmed}?documentId={$documentId}` +
    `&workspaceOrVersion={$workspaceOrVersion}` +
    `&workspaceOrVersionId={$workspaceOrVersionId}` +
    `&elementId={$elementId}`
  );
}

export const LIVE_PANEL_URL = `https://elitoutback.github.io${LIVE_PANEL_PATH}`;
export const TEST_PANEL_URL = `https://elitoutback.github.io${TEST_PANEL_PATH}`;
