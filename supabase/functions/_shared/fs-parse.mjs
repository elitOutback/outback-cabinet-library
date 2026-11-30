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
  return null;
}

export function planeFacesFromEval(payload) {
  const value = parseEvalResult(payload);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const faces = {};
  for (const name of ["Top", "Front", "Right"]) {
    const entry = value[name];
    if (typeof entry === "string" && entry) faces[name] = entry;
    else if (Array.isArray(entry) && typeof entry[0] === "string") faces[name] = entry[0];
  }
  return faces.Top || faces.Front || faces.Right ? faces : null;
}

export function pointFromEval(payload) {
  const value = parseEvalResult(payload);
  if (Array.isArray(value) && value.length >= 3 && value.every((n) => typeof n === "number")) {
    return { x: value[0], y: value[1], z: value[2] };
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const x = numberAt(value.x);
    const y = numberAt(value.y);
    const z = numberAt(value.z);
    if (x == null || y == null || z == null) return null;
    return { x, y, z };
  }
  return null;
}

function numberAt(value) {
  if (typeof value === "number") return value;
  if (Array.isArray(value) && typeof value[0] === "number") return value[0];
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

export const PLANE_SCRIPT = `function(context is Context, queries) {
  return {
    "Top" : transientQueriesToStrings(evaluateQuery(context, qCreatedBy(makeId("Top"), EntityType.FACE))),
    "Front" : transientQueriesToStrings(evaluateQuery(context, qCreatedBy(makeId("Front"), EntityType.FACE))),
    "Right" : transientQueriesToStrings(evaluateQuery(context, qCreatedBy(makeId("Right"), EntityType.FACE)))
  };
}`;

/**
 * World position of a picked vertex in meters. The picked id goes into the script as a transient
 * id (the same ids transientQueriesToStrings returns), checked against a strict pattern first.
 */
export function vertexScript(pickId) {
  if (!/^[A-Za-z0-9+/._-]{1,64}$/.test(String(pickId || ""))) throw new Error("bad pick id");
  return `function(context is Context, queries) {
  var p = evVertexPoint(context, { "vertex" : { "queryType" : QueryType.TRANSIENT, "transientId" : "${pickId}" } as Query });
  return { "x" : p[0] / meter, "y" : p[1] / meter, "z" : p[2] / meter };
}`;
}

export function matchPartThumbnail(parts, cabinetName) {
  const list = Array.isArray(parts) ? parts : [];
  const wanted = String(cabinetName || "").trim().toLowerCase();
  if (!wanted) return null;
  const ranked = list
    .map((part) => ({ part, score: scorePart(part, wanted) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.part || null;
}

function scorePart(part, wanted) {
  const name = String(part?.name || "").trim().toLowerCase();
  if (!name) return 0;
  let score = 0;
  if (name === wanted) score = 3;
  else if (name.startsWith(wanted)) score = 2;
  else return 0;
  if (String(part.bodyType || "").toLowerCase() === "solid") score += 1;
  return score;
}

export function thumbnailHref(part) {
  const thumb = part?.thumbnail || part?.thumbnailInfo || null;
  if (!thumb) return null;
  if (typeof thumb.href === "string") return thumb.href;
  const sizes = thumb.sizes || thumb.thumbnails || [];
  if (Array.isArray(sizes)) {
    const row = sizes.find((size) => typeof size?.href === "string");
    if (row) return row.href;
  }
  return null;
}
