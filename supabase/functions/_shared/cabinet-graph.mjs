/**
 * Which features make up one cabinet.
 *
 * A cabinet is one "02 Cabinet Shape" feature (featureType cabinetShape) plus every feature that
 * depends only on it (face frame, mid stile/rail, interior, doors and drawers, obstacles and their
 * sketches, custom parts, remove/split...), plus the sketches it is built from.
 *
 * Dependencies are read from the feature's own query strings (see query-codec.mjs), so a sketch
 * between two tools no longer splits a cabinet (the old "every sketch starts a cabinet" rule cut
 * the drawers off Kitchen Base), and a loose sketch is not shown as a cabinet.
 */
import { idsInQueryString, sketchEntityOfQuery } from "./query-codec.mjs";

export const CABINET_ROOT_TYPES = new Set(["cabinetShape"]);
export const JOB_SETTINGS_TYPES = new Set(["cabinetJobSettings"]);
/** Features that serve the whole job and are never copied with one cabinet. */
export const JOB_WIDE_TYPES = new Set(["cabinetJobSettings", "cabinetCncLayout"]);

export function isSketchFeature(feature) {
  if (!feature) return false;
  if (feature.featureType === "newSketch") return true;
  return /BTMSketch/i.test(String(feature.btType || ""));
}

export function isJobSettingsFeature(feature) {
  if (!feature) return false;
  if (JOB_SETTINGS_TYPES.has(feature.featureType)) return true;
  const name = String(feature.name || "");
  return /^0?1\s*job\s*settings$/i.test(name.trim()) && !isSketchFeature(feature);
}

export function isCabinetRoot(feature) {
  return Boolean(feature && CABINET_ROOT_TYPES.has(feature.featureType));
}

/** Map every feature id and sub-feature id to the top-level feature that owns it. */
export function ownerIndex(features) {
  const owner = new Map();
  const visit = (feature, top) => {
    if (feature?.featureId) owner.set(feature.featureId, top);
    for (const sub of feature?.subFeatures || []) visit(sub, top);
  };
  for (const feature of features || []) if (feature?.featureId) visit(feature, feature.featureId);
  return owner;
}

/**
 * Top-level feature ids this feature points at.
 * A sketch's constraints and its sub-features (the implicit mate connector it sits on, used/projected
 * edges) are skipped: they only place or lock the sketch against outside geometry (Eli's sketches sit
 * on a mate connector at a FLOOR PLAN corner). Copying re-points or drops them.
 */
export function featureRefs(feature, owner) {
  const ids = new Set(owner.keys());
  const found = new Set();
  const walk = (node, inConstraints) => {
    if (Array.isArray(node)) return node.forEach((item) => walk(item, inConstraints));
    if (!node || typeof node !== "object") return;
    for (const [key, child] of Object.entries(node)) {
      if ((key === "constraints" || key === "subFeatures") && node === feature && isSketchFeature(node)) continue;
      if (key === "queryString" && typeof child === "string") {
        for (const id of idsInQueryString(child, ids)) found.add(owner.get(id));
      } else if (key === "featureId" && typeof child === "string" && node.btType && /Query/.test(node.btType)) {
        if (owner.has(child)) found.add(owner.get(child));
      } else if (typeof child === "object") {
        walk(child, inConstraints);
      }
    }
  };
  walk(feature, false);
  found.delete(feature.featureId);
  return found;
}

function paramOf(feature, parameterId) {
  return (feature?.parameters || []).find((param) => param?.parameterId === parameterId) || null;
}

export function paramValue(feature, parameterId) {
  const param = paramOf(feature, parameterId);
  if (!param) return undefined;
  if ("value" in param) return param.value;
  return param.expression;
}

/** The sketch features a Cabinet Shape is drawn from, main one first. */
export function baseSketchIdsOf(root, owner) {
  const order = ["plan", "faces", "endSketch", "faceSketch", "ends", "backs"];
  const ids = [];
  for (const parameterId of order) {
    const param = paramOf(root, parameterId);
    for (const query of param?.queries || []) {
      if (query.featureId && owner.has(query.featureId)) ids.push(owner.get(query.featureId));
      const pick = sketchEntityOfQuery(query.queryString);
      if (pick?.sketchFeatureId && owner.has(pick.sketchFeatureId)) ids.push(owner.get(pick.sketchFeatureId));
      for (const id of idsInQueryString(query.queryString, new Set(owner.keys()))) ids.push(owner.get(id));
    }
  }
  return [...new Set(ids)];
}

/** The main face edge (first "Faces" pick) of a Cabinet Shape, as { sketchFeatureId, entityId }. */
export function mainFaceEdge(root) {
  for (const query of paramOf(root, "faces")?.queries || []) {
    const pick = sketchEntityOfQuery(query.queryString);
    if (pick) return pick;
  }
  return null;
}

export function cabinetNumberOf(root, ordinal) {
  if (paramValue(root, "overrideNumber") === true) {
    const typed = String(paramValue(root, "cabinetNumber") || "").trim();
    if (typed) return typed;
  }
  return String(ordinal);
}

const TYPE_WORDS = { BASE: "Base", UPPER: "Upper", FULL_HEIGHT: "Full height", CUSTOM: "Custom" };

/** "Storage Console [3]" — what the Cabinet Shape shows in Onshape's feature list. */
export function cabinetLabel(root, ordinal) {
  const typed = String(paramValue(root, "cabinetName") || "").trim();
  return `${typed || "Cabinet"} [${cabinetNumberOf(root, ordinal)}]`;
}

export function cabinetName(root) {
  return String(paramValue(root, "cabinetName") || "").trim();
}

export function cabinetTypeWord(root) {
  const value = paramValue(root, "cabinetType");
  return TYPE_WORDS[value] || null;
}

/** Feature name as the feature list shows it: "#cabLabel Face Frame" -> "Storage Console [3] Face Frame". */
export function displayFeatureName(feature, label) {
  let name = String(feature?.name || feature?.featureType || "Feature");
  if (label) name = name.replace(/#cabLabel/g, label);
  name = name.replace(/\s*\(#count\)/g, "").replace(/#\w+/g, "").replace(/\s+/g, " ").trim();
  return name || feature?.featureType || "Feature";
}

/**
 * Group the feature list into cabinets.
 * Returns { jobSettingsFeatureId, cabinets: [{ id, rootId, label, name, features, baseSketchIds, sharedWith }] }.
 */
export function groupCabinets(features) {
  const list = (Array.isArray(features) ? features : []).filter((feature) => feature?.featureId);
  const owner = ownerIndex(list);
  const byId = new Map(list.map((feature) => [feature.featureId, feature]));
  const jobSettings = list.find(isJobSettingsFeature) || null;
  const jobIds = new Set(list.filter(isJobSettingsFeature).map((feature) => feature.featureId));

  const refs = new Map();
  for (const feature of list) {
    const found = featureRefs(feature, owner);
    for (const id of jobIds) found.delete(id);
    refs.set(feature.featureId, found);
  }

  const owners = new Map();
  for (const feature of list) {
    if (isCabinetRoot(feature)) {
      owners.set(feature.featureId, new Set([feature.featureId]));
      continue;
    }
    const mine = new Set();
    for (const ref of refs.get(feature.featureId)) for (const root of owners.get(ref) || []) mine.add(root);
    owners.set(feature.featureId, mine);
  }

  const roots = list.filter((feature) => isCabinetRoot(feature) && !feature.suppressed);
  const cabinets = [];
  roots.forEach((root, index) => {
    const rootId = root.featureId;
    const members = new Set();
    for (const feature of list) {
      if (JOB_WIDE_TYPES.has(feature.featureType)) continue;
      const mine = owners.get(feature.featureId);
      if (mine.size === 1 && mine.has(rootId)) members.add(feature.featureId);
    }
    const sharedWith = new Set();
    const pending = [...members];
    while (pending.length) {
      const id = pending.pop();
      for (const ref of refs.get(id) || []) {
        if (members.has(ref) || jobIds.has(ref)) continue;
        const refOwners = owners.get(ref) || new Set();
        if (refOwners.size) {
          for (const other of refOwners) if (other !== rootId) sharedWith.add(other);
          continue;
        }
        members.add(ref);
        pending.push(ref);
      }
    }
    const baseIds = baseSketchIdsOf(root, owner).filter((id) => isSketchFeature(byId.get(id)));
    for (const id of baseIds) {
      if (!members.has(id)) {
        for (const other of owners.get(id) || []) if (other !== rootId) sharedWith.add(other);
        members.add(id);
      }
    }
    const ordered = list.filter((feature) => members.has(feature.featureId));
    const label = cabinetLabel(root, index + 1);
    cabinets.push({
      id: rootId,
      rootId,
      ordinal: index + 1,
      label,
      name: cabinetName(root) || label,
      typeWord: cabinetTypeWord(root),
      features: ordered,
      baseSketchIds: baseIds,
      sharedWith: [...sharedWith],
      knownIds: [...owner.keys()],
      refs: Object.fromEntries(ordered.map((feature) => [feature.featureId, [...refs.get(feature.featureId)].filter((id) => members.has(id))])),
    });
  });
  return { jobSettingsFeatureId: jobSettings?.featureId || null, cabinets };
}
