/** Library document given by Outback. Workspace is resolved at runtime. */
export const DEFAULT_LIBRARY_DOCUMENT_ID = "ffb2d7d79c6f1acfbfdcffac";

/**
 * Document that owns the cabinet Feature Studios (Cabinet Case, Cabinet Openings, Cabinet Output...).
 * The library's Kitchen Base tab points at versions of this document. Override with TOOLS_DOCUMENT_ID.
 */
export const DEFAULT_TOOLS_DOCUMENT_ID = "b6e7aa5deac080bf6c6f7868";

/**
 * Feature Studio tab names Eli uses for the cabinet tools.
 * These are element names, not Part Studio category names.
 */
export const TOOL_STUDIO_NAMES = [
  "01 Job Settings",
  "02 Cabinet Shape",
  "03 Obstacle",
  "04 Face Frame",
  "05 Mid Stile/Rail",
  "06 Interior",
  "07 Remove/Split",
  "08 Panel",
  "09 Add Custom Part",
  "10 Pocket Hole",
  "11 Door/Drawer",
  "12 CNC Layout",
  "13 Countertop",
];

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
