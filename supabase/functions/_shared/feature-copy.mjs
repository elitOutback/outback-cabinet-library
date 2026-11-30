/**
 * Turn one cabinet's features into the bodies posted to addPartStudioFeature, for Save (job ->
 * library) and Insert (library -> job). Nothing here calls Onshape.
 *
 * POST body: { "btType": "BTFeatureDefinitionCall-1406", "feature": { ... } }
 * https://onshape-public.github.io/docs/api-adv/featureaccess/
 *
 * What makes a copy stay linked (the Nov 29 fixes):
 * - Onshape always gives a posted feature a new id, so features are posted one at a time and every
 *   later feature's queries are re-pointed at the new ids (remapFeatureRefs), including the ids
 *   inside qCompressed query strings (query-codec.mjs).
 * - The features guide says that when a query has both, "only deterministicIds will be used".
 *   Those ids belong to the source Part Studio, so they are removed and the history-based
 *   queryString is what Onshape resolves in the new Part Studio.
 * - Feature Studio namespaces are re-pointed by the caller (namespaces.mjs) so a library copy
 *   points at a version of the tools document, never at an element that is not in the library.
 */
import { randomFeatureId } from "./crypto-box.mjs";
import {
  cabinetLabel,
  displayFeatureName,
  isCabinetRoot,
  isSketchFeature,
  mainFaceEdge,
  ownerIndex,
} from "./cabinet-graph.mjs";
import { idsInQueryString, remapQueryString, splitCompressed } from "./query-codec.mjs";
import { rewriteNamespaces } from "./namespaces.mjs";
import {
  ORIGIN_VERTEX_QUERY,
  backLeftCorner,
  mateConnectorPlaneQuery,
  mateConnectorSubFeature,
  moveSketchToTopPlane,
  plainOriginMate,
  sketchPlacement,
  stripPositionLocks,
  translateSketchGeometry,
  worldToSketch,
} from "./sketch-placement.mjs";
import { resetOverrides } from "./overrides.mjs";
import { frontCenterConnector, isBuiltInBackLeftConnector } from "./connectors.mjs";

export { isSketchFeature, isJobSettingsFeature, groupCabinets } from "./cabinet-graph.mjs";

const DEFAULT_FEATURE_IDS = new Set(["Origin", "Top", "Front", "Right"]);

export function featureCall(feature) {
  return { btType: "BTFeatureDefinitionCall-1406", feature };
}

function isQueryNode(node) {
  return Boolean(node && typeof node === "object" && /Individual.*Query|Query-1/.test(String(node.btType || "")));
}

/** Re-point feature ids inside every query of a feature (not the feature's own id). */
export function remapFeatureRefs(feature, idMap, problems = []) {
  if (!idMap.size) return feature;
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    if (isQueryNode(node)) {
      if (typeof node.queryString === "string" && node.queryString) {
        const result = remapQueryString(node.queryString, idMap);
        if (!result.ok) problems.push("A pick could not be re-pointed (unreadable query).");
        node.queryString = result.queryString;
      }
      if (typeof node.featureId === "string" && idMap.has(node.featureId)) node.featureId = idMap.get(node.featureId);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "queryString") continue;
      if (child && typeof child === "object") walk(child);
    }
  };
  walk(feature);
  return feature;
}

/** Query objects inside a feature, with the parameter each sits in. */
function eachQuery(feature, visit) {
  const walk = (node, parameterId, holder) => {
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i -= 1) walk(node[i], parameterId, { list: node, index: i });
      return;
    }
    if (!node || typeof node !== "object") return;
    const pid = typeof node.parameterId === "string" ? node.parameterId : parameterId;
    if (isQueryNode(node)) {
      visit(node, pid, holder);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "subFeatures" || key === "constraints") continue;
      if (child && typeof child === "object") walk(child, pid, null);
    }
  };
  walk(feature.parameters, null, null);
  for (const sub of feature.subFeatures || []) walk(sub.parameters, null, null);
}

function param(feature, parameterId) {
  return (feature?.parameters || []).find((item) => item?.parameterId === parameterId) || null;
}

function freshSubFeatureId() {
  return randomFeatureId().slice(0, 15);
}

/**
 * Clean the copied features: drop stale deterministic ids, drop picks of things that are not being
 * copied, strip sketch locks to outside geometry. `knownIds` is every feature id in the source Part
 * Studio, so a pick of a feature that is not copied can be told apart from text that only looks like one.
 */
function cleanFeatures(features, { knownIds, jobMap, warnings, label, anchorIds }) {
  const owner = ownerIndex(features);
  const allowed = new Set([...DEFAULT_FEATURE_IDS, ...owner.keys(), ...jobMap.keys()]);
  const candidates = new Set([...(knownIds || []), ...owner.keys(), ...jobMap.keys()]);
  for (const feature of features) {
    const shown = displayFeatureName(feature, label);
    if (isSketchFeature(feature)) Object.assign(feature, stripPositionLocks(feature));
    const skip = new Set();
    if (anchorIds.has(feature.featureId)) {
      const placement = sketchPlacement(feature);
      const mate = placement.kind === "mate" ? feature.subFeatures.find((sub) => sub.featureId === placement.subFeatureId) : null;
      for (const item of mate?.parameters || []) for (const query of item.queries || []) skip.add(query);
      if (placement.kind === "other" && placement.query) skip.add(placement.query);
    }
    eachQuery(feature, (query, parameterId, holder) => {
      if (skip.has(query)) return;
      const hasHistory = (typeof query.queryString === "string" && query.queryString.trim()) || query.featureId;
      if (!hasHistory) {
        if (Array.isArray(query.deterministicIds) && query.deterministicIds.length && holder) {
          holder.list.splice(holder.index, 1);
          warnings.push(`${shown}: one pick in "${parameterId}" had no history and was dropped. Re-pick it.`);
        }
        return;
      }
      if ("deterministicIds" in query) query.deterministicIds = [];
      const outside = [...referencedIdsOfQuery(query, candidates)].filter((id) => !allowed.has(id));
      if (outside.length && holder) {
        holder.list.splice(holder.index, 1);
        warnings.push(`${shown}: a pick in "${parameterId}" pointed at something outside this cabinet and was dropped.`);
      }
    });
    // sub-features (used/projected edges) that pointed outside lose their picks; drop them if empty
    if (isSketchFeature(feature) && !anchorIds.has(feature.featureId)) {
      for (const sub of feature.subFeatures || []) {
        if (sub.featureType === "mateConnector") continue;
        const picks = (sub.parameters || []).flatMap((item) => item.queries || []);
        if (!picks.length) warnings.push(`${shown}: an edge it used from outside the cabinet is no longer linked.`);
      }
    }
  }
}

/** Find feature ids mentioned in a feature that are not among `known` (used for the outside check). */
export function referencedIds(feature, candidates) {
  const found = new Set();
  eachQuery(feature, (query) => {
    if (query.featureId && candidates.has(query.featureId)) found.add(query.featureId);
    for (const id of idsInQueryString(query.queryString, candidates)) found.add(id);
  });
  return found;
}

function renumberSubFeatures(feature) {
  const map = new Map();
  for (const sub of feature.subFeatures || []) {
    if (!sub.featureId) continue;
    const next = freshSubFeatureId();
    map.set(sub.featureId, next);
    sub.featureId = next;
  }
  if (map.size) remapFeatureRefs(feature, map);
  return map;
}

/**
 * Put an anchor sketch on its own mate connector at `originQuery`, with the back left corner of the
 * cabinet at the connector. Returns a description for the response.
 */
function anchorSketch(sketch, { faceEntityId, originQuery, warnings, shown, pickWorld, cornerOverride }) {
  const corner = cornerOverride || backLeftCorner(sketch, faceEntityId);
  // On the floor (the Origin, or a picked point at height 0) a Top plane sketch is just slid
  // over, so no mate connector is added to the sketch. Eli: the one older inserts added "gets
  // in the way". A sketch still on the plain Origin connector goes back on the Top plane first.
  const atOrigin = originQuery === ORIGIN_VERTEX_QUERY_OBJECT;
  const onFloor = pickWorld ? Math.abs(Number(pickWorld.z) || 0) < 1e-7 : atOrigin;
  if (onFloor && corner && plainOriginMate(sketch)) Object.assign(sketch, moveSketchToTopPlane(sketch));
  const placement = sketchPlacement(sketch);
  if (onFloor && corner && placement.kind === "plane" && placement.planeName === "Top") {
    const target = pickWorld ? { x: Number(pickWorld.x) || 0, y: Number(pickWorld.y) || 0 } : { x: 0, y: 0 };
    Object.assign(sketch, translateSketchGeometry(sketch, target.x - corner.x, target.y - corner.y));
    return { moved: true, how: "top-plane", corner: corner.source, landing: [target.x, target.y, 0] };
  }
  if (placement.kind === "plane" && placement.planeName !== "Top") {
    if (!corner) return { moved: false, how: "no-points" };
    let target = { x: 0, y: 0 };
    if (pickWorld) {
      const local = worldToSketch(placement.planeName, pickWorld);
      if (local) target = local;
    } else if (originQuery !== ORIGIN_VERTEX_QUERY_OBJECT) {
      warnings.push(`${shown} is drawn on the ${placement.planeName} plane, so it was moved to the picked point but is not tied to it.`);
    }
    Object.assign(sketch, translateSketchGeometry(sketch, target.x - corner.x, target.y - corner.y));
    return { moved: true, how: `${placement.planeName}-plane`, corner: corner.source };
  }
  let mate = null;
  if (placement.kind === "mate") {
    mate = sketch.subFeatures.find((sub) => sub.featureId === placement.subFeatureId);
  } else {
    if (placement.kind === "other") {
      warnings.push(`${shown} was drawn on a face that is not part of this cabinet. It was put flat on the Top plane at the placement point.`);
    }
    const id = freshSubFeatureId();
    mate = mateConnectorSubFeature(id, null);
    sketch.subFeatures = [...(sketch.subFeatures || []), mate];
    const plane = param(sketch, "sketchPlane");
    if (plane) {
      plane.queries = [mateConnectorPlaneQuery(id)];
    } else {
      sketch.parameters = [...(sketch.parameters || []), { btType: "BTMParameterQueryList-148", parameterId: "sketchPlane", queries: [mateConnectorPlaneQuery(id)] }];
    }
  }
  for (const item of mate.parameters || []) {
    if (item.parameterId === "originType") item.value = "ON_ENTITY";
    if (item.parameterId === "originQuery") item.queries = [structuredClone(originQuery)];
    if (["secondaryOriginQuery", "originAdditionalQuery", "primaryAxisQuery", "secondaryAxisQuery", "ownerPart", "attachTo"].includes(item.parameterId)) {
      item.queries = [];
    }
  }
  if (corner && (Math.abs(corner.x) > 1e-9 || Math.abs(corner.y) > 1e-9)) {
    Object.assign(sketch, translateSketchGeometry(sketch, -corner.x, -corner.y));
  }
  return { moved: true, how: "mate-connector", corner: corner?.source || null };
}

const ORIGIN_VERTEX_QUERY_OBJECT = Object.freeze({ btType: "BTMIndividualQuery-138", queryString: ORIGIN_VERTEX_QUERY });

/** Sketches whose placement is not set by another copied feature. */
function anchorSketches(features, baseSketchIds) {
  const ids = new Set(features.map((feature) => feature.featureId));
  const out = [];
  for (const feature of features) {
    if (!isSketchFeature(feature)) continue;
    const placement = sketchPlacement(feature);
    if (placement.kind === "plane") {
      if (baseSketchIds.includes(feature.featureId)) out.push(feature);
      continue;
    }
    let onCopied = false;
    if (placement.kind === "mate") {
      const mate = feature.subFeatures.find((sub) => sub.featureId === placement.subFeatureId);
      const origin = mate?.parameters?.find((item) => item.parameterId === "originQuery");
      for (const query of origin?.queries || []) {
        if (referencedIdsOfQuery(query, ids).size) onCopied = true;
      }
    } else if (placement.query) {
      onCopied = referencedIdsOfQuery(placement.query, ids).size > 0;
    }
    if (!onCopied && (baseSketchIds.includes(feature.featureId) || placement.kind === "mate")) out.push(feature);
  }
  return out;
}

function referencedIdsOfQuery(query, ids) {
  const found = new Set();
  if (query?.featureId && ids.has(query.featureId)) found.add(query.featureId);
  for (const id of idsInQueryString(query?.queryString, ids)) found.add(id);
  return found;
}

/** Room names of a Job Settings feature, in order (the room plates are markerPart0, markerPart1, ...). */
export function roomNamesOf(jobSettingsFeature) {
  const rooms = (jobSettingsFeature?.parameters || []).find((item) => item.parameterId === "rooms");
  return (rooms?.items || []).map((item) => {
    const name = (item.parameters || []).find((row) => row.parameterId === "roomName");
    return String(name?.value || "");
  });
}

/** Room name a Cabinet Shape uses: the typed name, or the name of the room plate it picks. */
export function roomOf(root, roomNames = []) {
  const typed = param(root, "roomTyped");
  if (typed && String(typed.value || "").trim()) return String(typed.value).trim();
  for (const query of param(root, "roomRef")?.queries || []) {
    const split = splitCompressed(query.queryString || "");
    const body = split?.body || query.queryString || "";
    const match = body.match(/markerPart(\d+)plate/);
    if (match && roomNames[Number(match[1])]) return roomNames[Number(match[1])];
  }
  return "";
}

/**
 * The room plate pick only works in the Part Studio it was made in, so copies carry the room by
 * name: Save keeps the name of the room the cabinet was in; Insert uses the room typed in the
 * panel, or keeps the saved one when the box is left blank.
 */
function setRoom(features, { mode, room, roomNames }) {
  for (const feature of features) {
    if (!isCabinetRoot(feature)) continue;
    const name = mode === "insert" && room ? room : roomOf(feature, roomNames);
    const ref = param(feature, "roomRef");
    if (ref) ref.queries = [];
    const typed = param(feature, "roomTyped");
    if (typed) typed.value = name;
  }
}

/**
 * Shared steps for Save and Insert.
 * cabinet: from groupCabinets (features in tree order, baseSketchIds).
 */
function buildCopy({
  cabinet,
  featureIds,
  jobMap,
  namespaceFor,
  originQuery,
  pickWorld,
  room,
  rename,
  specsByType,
  keepOverrideKeys,
  roomNames,
  mode,
  anchorPoint = null,
  extraFeatures = [],
}) {
  const warnings = [];
  const all = cabinet.features;
  const root = all.find(isCabinetRoot);
  if (!root) return { ok: false, error: "This cabinet has no Cabinet Shape feature." };
  let chosen = new Set(featureIds && featureIds.length ? featureIds : all.map((feature) => feature.featureId));
  chosen.add(root.featureId);
  for (const id of cabinet.baseSketchIds || []) chosen.add(id);
  // a feature whose pick needs an unchecked feature cannot be copied alone
  let changed = true;
  const memberIds = new Set(all.map((feature) => feature.featureId));
  while (changed) {
    changed = false;
    for (const feature of all) {
      if (!chosen.has(feature.featureId)) continue;
      const needs = (cabinet.refs?.[feature.featureId] || []).filter((id) => memberIds.has(id));
      if (needs.some((id) => !chosen.has(id))) {
        chosen.delete(feature.featureId);
        changed = true;
        warnings.push(`${displayFeatureName(feature, cabinet.label)} was left out because a feature it is built on was unchecked.`);
      }
    }
  }
  let features = structuredClone(all.filter((feature) => chosen.has(feature.featureId)));
  if (mode === "save") {
    const before = features.length;
    features = features.filter((feature) => !isBuiltInBackLeftConnector(feature));
    if (features.length !== before) {
      warnings.push("The built-in Back left corner mate connector was not saved. Front center is added instead. Other connectors are kept.");
    }
  }
  const label = cabinet.label || cabinetLabel(root, cabinet.ordinal || 1);

  if (mode === "save" && specsByType && keepOverrideKeys) {
    const reset = resetOverrides(features, specsByType, keepOverrideKeys);
    if (reset.length) warnings.push(`${reset.length} unchecked style choice(s) were saved as the tool default.`);
  }
  const rootCopy = features.find(isCabinetRoot);
  if (rename) {
    const name = param(rootCopy, "cabinetName");
    if (name) name.value = rename;
  }
  setRoom(features, { mode, room, roomNames });

  for (const feature of features) renumberSubFeatures(feature);
  const anchors = anchorSketches(features, cabinet.baseSketchIds || []);
  cleanFeatures(features, { knownIds: cabinet.knownIds, jobMap, warnings, label, anchorIds: new Set(anchors.map((sketch) => sketch.featureId)) });

  const face = mainFaceEdge(rootCopy);
  const placements = [];
  const baseIds = cabinet.baseSketchIds || [];
  const mainSketch =
    anchors.find((sketch) => face && sketch.featureId === face.sketchFeatureId) ||
    anchors.find((sketch) => baseIds.includes(sketch.featureId)) ||
    anchors[0];
  const originKey = (sketch) => {
    const placement = sketchPlacement(sketch);
    if (placement.kind === "plane") return `plane:${placement.planeName}`;
    if (placement.kind !== "mate") return null;
    const mate = sketch.subFeatures.find((sub) => sub.featureId === placement.subFeatureId);
    const origin = mate?.parameters?.find((item) => item.parameterId === "originQuery");
    const moves = (mate?.parameters || [])
      .filter((item) => /^translation|^rotation/.test(item.parameterId))
      .map((item) => `${item.parameterId}=${item.expression ?? item.value}`)
      .join(",");
    return `mate:${origin?.queries?.[0]?.queryString || ""}:${moves}`;
  };
  let mainCorner = null;
  let mainKey = null;
  let mainLanding = null;
  if (mainSketch) {
    const faceEntityId = face && face.sketchFeatureId === mainSketch.featureId ? face.entityId : null;
    // A named connector lands on the pick in plan; the cabinet keeps the height it was saved at
    // (its sketch's own offset), the same as a back left corner insert.
    mainCorner = anchorPoint
      ? { x: anchorPoint.x, y: anchorPoint.y, source: `connector:${anchorPoint.name || ""}` }
      : backLeftCorner(mainSketch, faceEntityId);
    mainKey = originKey(mainSketch);
  }
  for (const sketch of anchors) {
    const shown = displayFeatureName(sketch, label);
    const same = sketch === mainSketch || (mainKey && originKey(sketch) === mainKey);
    if (!same) {
      warnings.push(`${shown} was placed on its own spot, not with the main cabinet sketch. Check where it landed.`);
    }
    const placed = anchorSketch(sketch, {
        faceEntityId: null,
        originQuery,
        warnings,
        shown,
        pickWorld,
        cornerOverride: same ? mainCorner : null,
    });
    if (sketch === mainSketch && placed.landing) mainLanding = placed.landing;
    placements.push({ sketch: sketch.name, main: sketch === mainSketch, ...placed });
  }

  const nsProblems = [];
  for (const feature of features) {
    rewriteNamespaces(feature, (ns) => {
      const next = namespaceFor ? namespaceFor(ns) : ns;
      if (next == null) nsProblems.push(ns);
      return next == null ? ns : next;
    });
  }
  if (nsProblems.length) {
    return {
      ok: false,
      error: "Some cabinet tools could not be found in a saved version of the tools document. Save a version of the tools document, then try again.",
      detail: [...new Set(nsProblems)],
    };
  }
  if (jobMap.size) for (const feature of features) remapFeatureRefs(feature, jobMap);

  // Sketches drawn on a face of the cabinet: Onshape measures a face sketch from the Part Studio
  // origin projected onto that face, so when the cabinet moves the sketch stays behind unless it is
  // shifted by the same amount. The server measures the move and shifts these before posting them.
  const anchorIdSet = new Set(anchors.map((sketch) => sketch.featureId));
  const faceSketchIds = new Set(
    features.filter((feature) => isSketchFeature(feature) && !anchorIdSet.has(feature.featureId) && sketchPlacement(feature).kind === "other").map((feature) => feature.featureId),
  );
  const mainPlacement = mainSketch ? sketchPlacement(mainSketch) : null;
  const main = mainSketch && !(mainPlacement?.kind === "plane" && mainPlacement.planeName !== "Top")
    ? { sourceId: mainSketch.featureId, corner: mainCorner ? { x: mainCorner.x, y: mainCorner.y } : { x: 0, y: 0 }, landing: mainLanding }
    : null;
  if (faceSketchIds.size && !main) {
    warnings.push("Sketches drawn on cabinet faces could not be moved with this cabinet. Check where they landed.");
  }

  const items = features.map((feature) => {
    const sourceId = feature.featureId;
    const body = structuredClone(feature);
    delete body.featureId;
    const item = { sourceId, name: displayFeatureName(feature, label), feature: body };
    if (main && faceSketchIds.has(sourceId)) item.faceSketch = true;
    if (main && sourceId === main.sourceId) item.mainSketch = true;
    if (anchorIdSet.has(sourceId)) item.anchorSketch = true;
    return item;
  });
  const extras = [...extraFeatures];
  let madeFront = null;
  if (mode === "save") {
    const already = [...features, ...extras].some((feature) => feature?.featureType === "mateConnector" && /^front center$/i.test(String(feature.name || "").trim()));
    if (!already) {
      const made = frontCenterConnector({ features });
      if (made.feature) {
        madeFront = made.feature;
        extras.unshift(made.feature);
      }
      else if (made.warning) warnings.push(made.warning);
    }
  }
  for (const extra of extras) {
    items.push({ sourceId: null, name: extra.name || "Mate connector", feature: structuredClone(extra), added: true, ...(extra === madeFront ? { addedFrontCenter: true } : {}) });
  }
  return { ok: true, items, warnings, placements, label, main: faceSketchIds.size ? main : null };
}

export function planSave({ cabinet, featureIds, sourceJobSettingsId, libraryJobSettingsId, name, namespaceFor, specsByType, keepOverrideKeys, roomNames, connectors = [] }) {
  const jobMap = new Map();
  if (sourceJobSettingsId && libraryJobSettingsId) jobMap.set(sourceJobSettingsId, libraryJobSettingsId);
  return buildCopy({
    cabinet,
    featureIds,
    jobMap,
    namespaceFor,
    originQuery: ORIGIN_VERTEX_QUERY_OBJECT,
    rename: String(name || "").trim(),
    specsByType,
    keepOverrideKeys,
    roomNames,
    mode: "save",
    extraFeatures: connectors,
  });
}

/**
 * Insert plan. pickId is the vertex the user clicked in the target Part Studio (a deterministic id
 * from that Part Studio, so it is valid there). No pick = the cabinet lands with its back left
 * corner on the Origin, as saved.
 */
export function planInsert({ cabinet, libraryJobSettingsId, targetJobSettingsId, room, pickId, pickWorld, namespaceFor, anchorPoint = null }) {
  const jobMap = new Map();
  if (libraryJobSettingsId && targetJobSettingsId) jobMap.set(libraryJobSettingsId, targetJobSettingsId);
  const originQuery = pickId
    ? { btType: "BTMIndividualQuery-138", deterministicIds: [pickId] }
    : ORIGIN_VERTEX_QUERY_OBJECT;
  const plan = buildCopy({
    cabinet,
    jobMap,
    namespaceFor,
    originQuery,
    pickWorld,
    room: String(room || "").trim(),
    mode: "insert",
    anchorPoint,
  });
  if (plan.ok && !targetJobSettingsId) {
    plan.warnings.push("This Part Studio has no Job Settings feature, so the cabinet uses the tool defaults. Add a Job Settings feature above it if the job needs its own settings.");
  }
  return plan;
}
