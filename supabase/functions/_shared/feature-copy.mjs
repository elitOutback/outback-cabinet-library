/**
 * Prepare feature JSON for addPartStudioFeature.
 *
 * POST body shape, documented:
 *   { "btType": "BTFeatureDefinitionCall-1406", "feature": { ... } }
 * A `features` array is not the working shape (Onshape forum 26720).
 * https://onshape-public.github.io/docs/api-adv/featureaccess/
 */

import { randomFeatureId } from "./crypto-box.mjs";
import {
  findBackLeftCorner,
  readSketchPlaneId,
  retargetSketchPlane,
  stripPositionLocks,
  translateSketchGeometry,
  worldToSketch,
} from "./sketch-placement.mjs";
import {
  collectToolStamp,
  readToolStamp,
  retargetNamespace,
  upsertToolStamp,
} from "./tool-version.mjs";

export function isSketchFeature(feature) {
  if (!feature) return false;
  const bt = String(feature.btType || feature.typeName || "");
  if (/Sketch/i.test(bt)) return true;
  return feature.featureType === "newSketch";
}

export function isJobSettingsFeature(feature) {
  const name = String(feature?.name || "");
  const type = String(feature?.featureType || "");
  if (/job\s*settings/i.test(name) || /jobsettings/i.test(type)) return true;
  if (/^01\b/.test(name) && /setting/i.test(name)) return true;
  return false;
}

/**
 * A top-level sketch starts a cabinet. A sketch named with a leading "+"
 * stays in the previous cabinet (an extra sketch that is not a new base).
 * Subfeatures are copied with their parent and do not start a cabinet.
 */
export function groupCabinets(features) {
  const list = Array.isArray(features) ? features : [];
  const cabinets = [];
  let current = null;
  let jobSettingsFeatureId = null;

  for (const feature of list) {
    if (isJobSettingsFeature(feature)) {
      if (!jobSettingsFeatureId) jobSettingsFeatureId = feature.featureId || null;
      continue;
    }
    if (isSketchFeature(feature) && !String(feature.name || "").startsWith("+")) {
      current = {
        id: feature.featureId || `cabinet-${cabinets.length + 1}`,
        features: [feature],
      };
      cabinets.push(current);
      continue;
    }
    if (!current) continue;
    current.features.push(feature);
  }

  return { jobSettingsFeatureId, cabinets };
}

export function cabinetDisplayName(cabinet) {
  const features = cabinet?.features || [];
  const sketch = features.find(isSketchFeature);
  const sketchName = String(sketch?.name || "").trim();
  const generic = /^(sketch|base)(\b|\s|\d)/i.test(sketchName);
  if (sketchName && !generic) return sketchName;
  const next = features.find((feature) => feature !== sketch && feature?.name);
  return next?.name || sketchName || "Cabinet";
}

export function listStyleChoices(features) {
  const choices = [];
  for (const feature of features || []) {
    for (const param of feature?.parameters || []) {
      if (!param?.parameterId) continue;
      const label = String(param.parameterName || param.parameterId);
      const haystack = `${param.parameterId} ${label}`;
      const isEnum = /Enum/i.test(param.btType || "") || Boolean(param.enumName);
      const named = /style|type|profile|material|species/i.test(haystack);
      if (!isEnum && !named) continue;
      choices.push({
        featureId: feature.featureId,
        featureName: feature.name || feature.featureType || "Feature",
        parameterId: param.parameterId,
        label,
        value: param.value ?? param.expression ?? "",
        kind: named && /style/i.test(haystack) ? "style" : "type",
      });
    }
  }
  return choices;
}

export function applyRoom(features, room) {
  const clean = String(room || "").trim();
  if (!clean) return { features, appliedToParameter: false };
  let applied = false;
  const next = structuredClone(features);
  for (const feature of next) {
    for (const param of feature.parameters || []) {
      const haystack = `${param.parameterId || ""} ${param.parameterName || ""}`;
      if (!/room/i.test(haystack)) continue;
      const isEnum = /Enum/i.test(param.btType || "") || Boolean(param.enumName);
      const isString = /String/i.test(param.btType || "");
      if (!isEnum && !isString) continue;
      param.value = clean;
      applied = true;
    }
  }
  if (!applied) {
    const sketch = next.find(isSketchFeature);
    if (sketch) sketch.name = `${sketch.name || "Cabinet"} — ${clean}`;
  }
  return { features: next, appliedToParameter: applied };
}

function remapString(value, idMap) {
  if (typeof value !== "string" || !idMap.size) return value;
  if (idMap.has(value)) return idMap.get(value);
  let next = value;
  for (const [from, to] of idMap) {
    if (from.length < 8) continue;
    if (next.includes(from)) next = next.split(from).join(to);
  }
  return next;
}

export function remapIds(value, idMap) {
  if (Array.isArray(value)) return value.map((item) => remapIds(item, idMap));
  if (!value || typeof value !== "object") {
    return typeof value === "string" ? remapString(value, idMap) : value;
  }
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "deterministicIds" && Array.isArray(child)) {
      out[key] = child.map((id) => remapString(id, idMap));
    } else if (key === "featureId" && typeof child === "string") {
      out[key] = idMap.get(child) || child;
    } else {
      out[key] = remapIds(child, idMap);
    }
  }
  return out;
}

export function dropUncheckedStyles(features, keepKeys) {
  const keep = new Set(keepKeys || []);
  return features.map((feature) => {
    const copy = structuredClone(feature);
    if (!Array.isArray(copy.parameters)) return copy;
    copy.parameters = copy.parameters.filter((param) => {
      if (!param?.parameterId) return true;
      const key = `${feature.featureId}:${param.parameterId}`;
      const choiceLike =
        /Enum/i.test(param.btType || "") ||
        Boolean(param.enumName) ||
        /style|type|profile|material|species/i.test(`${param.parameterId} ${param.parameterName || ""}`);
      if (!choiceLike) return true;
      return keep.has(key);
    });
    return copy;
  });
}

export function featureCall(feature) {
  return {
    btType: "BTFeatureDefinitionCall-1406",
    feature,
  };
}

function newIdMap(features, extraMap) {
  const idMap = new Map(extraMap || []);
  for (const feature of features) {
    if (feature?.featureId && !idMap.has(feature.featureId)) {
      idMap.set(feature.featureId, randomFeatureId());
    }
  }
  return idMap;
}

function retargetFeatureNamespaces(feature, toolContext, changes) {
  if (!feature || !toolContext?.retarget) return feature;
  const result = retargetNamespace(feature.namespace, toolContext);
  if (result.updated) {
    feature.namespace = result.namespace;
    changes.push({
      featureName: feature.name || feature.featureType,
      featureType: feature.featureType || null,
      from: result.from,
      to: toolContext.nextMicroversion,
      elementId: result.elementId,
    });
  } else if (feature.namespace && result.reason === "unrecognized") {
    changes.push({
      featureName: feature.name || feature.featureType,
      featureType: feature.featureType || null,
      warning: "namespace-unrecognized",
      namespace: feature.namespace,
    });
  }
  if (Array.isArray(feature.subFeatures)) {
    feature.subFeatures = feature.subFeatures.map((child) =>
      retargetFeatureNamespaces(child, toolContext, changes),
    );
  }
  return feature;
}

/**
 * Build the feature list that will be posted into the target Part Studio.
 * Does not call Onshape.
 */
export function planInsert({
  cabinetFeatures,
  libraryJobSettingsId,
  targetJobSettingsId,
  room,
  planeName,
  planeFaceId,
  worldPoint,
  toolElementIds,
  nextMicroversion,
  retargetTools = true,
}) {
  const warnings = [];
  if (!targetJobSettingsId) {
    return {
      ok: false,
      error: "This Part Studio has no Job Settings feature. Add 01 Job Settings, then insert the cabinet.",
      warnings,
      features: [],
    };
  }
  if (!String(room || "").trim()) {
    return { ok: false, error: "Choose a room before inserting.", warnings, features: [] };
  }

  let features = structuredClone(cabinetFeatures || []);
  const sketch = features.find(isSketchFeature);
  if (!sketch) {
    return { ok: false, error: "This cabinet has no base sketch to place.", warnings, features: [] };
  }

  const roomResult = applyRoom(features, room);
  features = roomResult.features;
  if (!roomResult.appliedToParameter) {
    warnings.push(
      "No room parameter was found on these features. The room was added to the base sketch name. If Eli's tools store the room under a different parameter id, say what that id is.",
    );
  }

  const corner = findBackLeftCorner(sketch);
  let dx = null;
  let dy = null;
  const sketchPoint = worldToSketch(planeName, worldPoint);
  if (!worldPoint) {
    warnings.push("No placement point was provided. The base sketch was not moved.");
  } else if (!sketchPoint) {
    warnings.push(
      `The base sketch plane (${planeName || "unknown"}) is not Top, Front, or Right, so the sketch was not moved. Drag the back left corner onto the point you picked.`,
    );
  } else if (!corner) {
    warnings.push("No base-sketch points were found, so the sketch was not moved.");
  } else {
    dx = sketchPoint.x - corner.x;
    dy = sketchPoint.y - corner.y;
    if (corner.source !== "named-point" && corner.source !== "named") {
      warnings.push(
        "Back left was taken as the minimum-X, maximum-Y corner of the base sketch. Name that sketch point \"Back left\" if this cabinet uses a different corner.",
      );
    }
  }

  const sketchIndex = features.findIndex(isSketchFeature);
  let placed = stripPositionLocks(features[sketchIndex]);
  if (dx != null && dy != null) placed = translateSketchGeometry(placed, dx, dy);
  if (planeFaceId) placed = retargetSketchPlane(placed, planeFaceId);
  else warnings.push("The target sketch plane face id was not resolved. The base sketch kept its original plane reference.");
  features[sketchIndex] = placed;

  const changes = [];
  if (retargetTools) {
    if (!nextMicroversion) {
      warnings.push(
        "No version microversion was found for the tools document. Cabinets were inserted with the tool version they were saved with. Version the tools document, then insert again.",
      );
    }
    features = features.map((feature) =>
      retargetFeatureNamespaces(
        feature,
        {
          retarget: true,
          elementIds: toolElementIds || [],
          nextMicroversion,
        },
        changes,
      ),
    );
  }

  const extra = new Map();
  if (libraryJobSettingsId && targetJobSettingsId) {
    extra.set(libraryJobSettingsId, targetJobSettingsId);
  } else if (!libraryJobSettingsId) {
    warnings.push("The library tab has no Job Settings feature to retarget. Cabinet features were copied as stored.");
  }
  const idMap = newIdMap(features, extra);
  features = features.map((feature) => remapIds(feature, idMap));

  const savedStamp = readToolStamp(sketch);
  return {
    ok: true,
    features,
    calls: features.map(featureCall),
    warnings,
    toolChanges: changes,
    savedToolStamp: savedStamp,
    placement: dx == null ? null : { dx, dy, corner: corner?.source || null, planeName: planeName || null },
    sketchPlaneWas: readSketchPlaneId(sketch),
  };
}

export function planSave({
  cabinetFeatures,
  selectedFeatureIds,
  keepStyleKeys,
  sourceJobSettingsId,
  libraryJobSettingsId,
  name,
  savedAt,
}) {
  const selected = new Set(selectedFeatureIds || []);
  let features = (cabinetFeatures || []).filter((feature) => selected.has(feature.featureId));
  if (!features.length) {
    return { ok: false, error: "Select at least the base sketch.", features: [] };
  }
  if (!features.some(isSketchFeature)) {
    return { ok: false, error: "The save has to include the base sketch.", features: [] };
  }
  features = dropUncheckedStyles(features, keepStyleKeys);
  features = structuredClone(features);
  if (name) {
    const sketch = features.find(isSketchFeature);
    if (sketch) sketch.name = name;
  }
  const stamp = collectToolStamp(features);
  stamp.savedAt = savedAt || new Date().toISOString();
  const sketchIndex = features.findIndex(isSketchFeature);
  features[sketchIndex] = upsertToolStamp(features[sketchIndex], stamp);

  const extra = new Map();
  if (sourceJobSettingsId && libraryJobSettingsId && sourceJobSettingsId !== libraryJobSettingsId) {
    extra.set(sourceJobSettingsId, libraryJobSettingsId);
  }
  const idMap = newIdMap(features, extra);
  features = features.map((feature) => remapIds(feature, idMap));
  return { ok: true, features, calls: features.map(featureCall), toolStamp: stamp };
}

export function summarizeCabinet(cabinet, sizeLabel) {
  const features = cabinet.features || [];
  const sketch = features.find(isSketchFeature);
  return {
    id: cabinet.id,
    name: cabinetDisplayName(cabinet),
    sizeLabel,
    featureCount: features.length,
    featureIds: features.map((feature) => feature.featureId),
    toolStamp: readToolStamp(sketch),
    hasNamedBackLeft: findBackLeftCorner(sketch)?.source === "named-point" || findBackLeftCorner(sketch)?.source === "named",
  };
}
