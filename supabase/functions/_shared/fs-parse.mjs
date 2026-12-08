/**
 * Unwrap a FeatureScript eval response enough to read strings and numbers.
 * The features guide shows BTFSValueArray of BTFSValueString. Map and number
 * wrappers are accepted when they use the same `value` field. Anything else
 * is returned as-is so a caller can record that it did not understand it.
 * https://onshape-public.github.io/docs/api-adv/featureaccess/
 */

export function unwrapFs(value) {
  if (Array.isArray(value)) return value.map(unwrapFs);
  if (!value || typeof value !== "object") return value;
  const bt = String(value.btType || "");
  if ("value" in value && /BTFSValue|btfsvalue/i.test(bt)) {
    return unwrapFs(value.value);
  }
  if (bt && !/map|object/i.test(bt) && "value" in value && Object.keys(value).every((key) => ["btType", "value", "typeTag", "type"].includes(key))) {
    return unwrapFs(value.value);
  }
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "btType" || key === "typeTag" || key === "type") continue;
    out[key] = unwrapFs(child);
  }
  return out;
}

export function parseEvalResult(payload) {
  if (!payload || typeof payload !== "object") return null;
  return unwrapFs(payload.result ?? payload);
}

export function firstString(value) {
  const flat = parseEvalResult(value);
  if (typeof flat === "string") return flat;
  if (Array.isArray(flat)) {
    const found = flat.find((item) => typeof item === "string" && item);
    return found || null;
  }
  if (flat && typeof flat === "object") {
    for (const key of ["message", "notes", "text"]) {
      if (typeof flat[key] === "string" && flat[key]) return flat[key];
    }
  }
  return null;
}

export function microversionOf(payload) {
  if (!payload) return null;
  if (typeof payload === "string" && /^[0-9a-f]{24}$/i.test(payload)) return payload;
  const id = payload.microversion || payload.microversionId || payload.id;
  return typeof id === "string" ? id : null;
}

export function workspaceIdOf(payload) {
  const list = Array.isArray(payload) ? payload : payload?.items || payload?.workspaces || [];
  if (!list.length) return null;
  const main = list.find((row) => String(row?.name || "").toLowerCase() === "main");
  const chosen = main || list[0];
  return chosen.id || chosen.workspaceId || null;
}

export function parseSessionProfile(payload) {
  if (!payload || typeof payload !== "object") return null;
  const id = payload.id || payload.userId || null;
  const email = payload.email || payload.userEmail || null;
  const name = payload.name || [payload.firstName, payload.lastName].filter(Boolean).join(" ") || null;
  if (!id && !email) return null;
  return { id: id || null, email: email || null, name: name || email || id };
}
