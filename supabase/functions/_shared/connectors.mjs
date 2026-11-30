/**
 * Named mate connectors saved with a library cabinet: several ways to drop the same cabinet in.
 *
 * A named connector is a top-level Mate Connector feature that belongs to the cabinet (it picks a
 * point of the cabinet's sketch, so groupCabinets already puts it in the cabinet). Its name is the
 * one Eli typed, e.g. "Front Left Corner". On insert the chosen connector's point lands on the
 * picked point (or the Origin); with no connector chosen the back left corner is used, as before.
 *
 * Save can add connectors too: the user picks a point of the cabinet's sketch in the job, names it,
 * and the copy gets a Mate Connector feature built the same way Onshape builds Eli's own:
 * ON_ENTITY at a sketch point, owned by the cabinet's composite part.
 */
import { joinCompressed, untokenize } from "./query-codec.mjs";
import { isCabinetRoot, isSketchFeature, mainFaceEdge } from "./cabinet-graph.mjs";
import { sketchSegments } from "./sketch-placement.mjs";

const SAFE_ID = /^[A-Za-z0-9_]{1,40}$/;
const SAFE_POINT = /^[A-Za-z0-9_.]{1,80}$/;

function word(text) {
  return { kind: "S", parts: [{ text }] };
}
function typeName(text) {
  return { kind: "B", text };
}

/** query=qCompressed(...) for a sketch point, the form Onshape writes for a picked sketch vertex. */
export function sketchPointQueryString(sketchFeatureId, pointId) {
  return sketchEntityQueryString(sketchFeatureId, pointId, "VERTEX");
}

/** Same form for a sketch line or arc (entityType EDGE), used for connectors at a midpoint or center. */
export function sketchEntityQueryString(sketchFeatureId, pointId, entityType = "VERTEX") {
  if (!SAFE_ID.test(sketchFeatureId) || !SAFE_POINT.test(pointId)) throw new Error("bad sketch point");
  if (entityType !== "VERTEX" && entityType !== "EDGE") throw new Error("bad entity type");
  const tokens = [
    typeName("Query"),
    { kind: "M", raw: "5" },
    word("entityType"), typeName("EntityType"), word(entityType),
    word("historyType"), word("CREATION"),
    word("operationId"), typeName("Id"), { kind: "A", raw: "1" },
    { kind: "S", parts: [{ text: sketchFeatureId }, { text: "wireOp" }] },
    word("queryType"), word("SKETCH_ENTITY"),
    word("sketchEntityId"),
    { kind: "S", parts: pointId.split(".").map((text) => ({ text })) },
  ];
  return joinCompressed(untokenize(tokens));
}

/** query for the cabinet's composite part (what Eli's own connectors use as owner). */
export function compositePartQueryString(rootFeatureId) {
  if (!SAFE_ID.test(rootFeatureId)) throw new Error("bad feature id");
  const tokens = [
    typeName("Query"),
    { kind: "M", raw: "4" },
    word("entityType"), typeName("EntityType"), word("BODY"),
    word("historyType"), word("CREATION"),
    word("operationId"), typeName("Id"), { kind: "A", raw: "1" },
    { kind: "S", parts: [{ text: rootFeatureId }, { text: "composite" }, { text: "opCreateCompositePart" }] },
    word("queryType"), word("DUMMY"),
  ];
  return joinCompressed(untokenize(tokens));
}

const q = (queryString) => ({ btType: "BTMIndividualQuery-138", deterministicIds: [], queryString });
const list = (parameterId, queries = []) => ({ btType: "BTMParameterQueryList-148", parameterId, queries });
const enumP = (parameterId, enumName, value) => ({ btType: "BTMParameterEnum-145", parameterId, enumName, value, namespace: "" });
const boolP = (parameterId, value) => ({ btType: "BTMParameterBoolean-144", parameterId, value });
const qty = (parameterId, expression) => ({ btType: "BTMParameterQuantity-147", parameterId, expression, value: 0, isInteger: false });

/** A top-level Mate Connector feature at a sketch point (copy of the shape of Eli's "Front Left Corner"). */
export const FRONT_CENTER_NAME = "Front center";

/** The automatic back-left connector. User-named connectors such as Center-Center do not match. */
export function isBuiltInBackLeftConnector(feature) {
  return feature?.featureType === "mateConnector" && /^back left corner$/i.test(String(feature.name || "").trim());
}

export function namedConnectorFeature({ name, sketchFeatureId, pointId, edgeId, inference, rootFeatureId, turn = null }) {
  // A sketch point: the point itself. A sketch line: its midpoint. An arc or circle: its center.
  const origin = edgeId ? sketchEntityQueryString(sketchFeatureId, edgeId, "EDGE") : sketchPointQueryString(sketchFeatureId, pointId);
  const inferenceType = edgeId ? (inference === "CENTER" ? "CENTER" : "MID_POINT") : "POINT";
  return {
    btType: "BTMFeature-134",
    featureType: "mateConnector",
    name: String(name || "Mate connector").slice(0, 80),
    suppressed: false,
    namespace: "",
    returnAfterSubfeatures: false,
    subFeatures: [],
    parameters: [
      enumP("originType", "OriginCreationType", "ON_ENTITY"),
      list("originQuery", [q(origin)]),
      enumP("entityInferenceType", "EntityInferenceType", inferenceType),
      list("secondaryOriginQuery"),
      list("originAdditionalQuery"),
      boolP("realign", false),
      list("primaryAxisQuery"),
      list("secondaryAxisQuery"),
      boolP("transform", Boolean(turn)),
      qty("translationX", "0 in"),
      qty("translationY", "0 in"),
      qty("translationZ", "0 in"),
      enumP("rotationType", "RotationType", turn?.rotationType || "ABOUT_Z"),
      qty("rotation", turn?.rotation || "0 deg"),
      boolP("allowOwnerEntity", true),
      boolP("requireOwnerPart", true),
      list("ownerPart", rootFeatureId ? [q(compositePartQueryString(rootFeatureId))] : []),
      enumP("attachmentOption", "AttachmentOption", "TO_OWNER"),
      list("attachTo"),
      boolP("specifyNormal", false),
      qty("nx", "0"),
      qty("ny", "0"),
      qty("nz", "0"),
      boolP("flipPrimary", false),
      enumP("secondaryAxisType", "MateConnectorAxisType", turn?.secondaryAxisType || "PLUS_X"),
      boolP("isForSubFeature", false),
    ],
  };
}

/** Named connectors of a cabinet, in feature-list order. */
export function namedConnectorsOf(cabinet) {
  return (cabinet?.features || [])
    .filter((feature) => feature.featureType === "mateConnector" && !feature.suppressed)
    .map((feature) => ({ id: feature.featureId, name: String(feature.name || "Mate connector") }));
}

/** Every point id of a sketch (line ends, arc ends and centers, lone points). */
export function sketchPointIds(sketch) {
  const ids = [];
  for (const entity of sketch?.entities || []) {
    for (const key of ["startPointId", "endPointId", "centerId"]) {
      if (entity[key]) ids.push(String(entity[key]));
    }
    if (/SketchPoint/.test(String(entity.btType || "")) && entity.entityId) ids.push(String(entity.entityId));
  }
  return [...new Set(ids)].filter((id) => SAFE_POINT.test(id));
}

/** Every line / arc / circle id of a sketch (not points, not text). */
export function sketchCurveIds(sketch) {
  const ids = [];
  for (const entity of sketch?.entities || []) {
    if (/SketchCurve/.test(String(entity.btType || "")) && entity.entityId) ids.push(String(entity.entityId));
  }
  return [...new Set(ids)].filter((id) => SAFE_POINT.test(id));
}

/**
 * FeatureScript that matches picks to the cabinet's own sketches (every profile sketch of the
 * cabinet, construction geometry too). A pick can be:
 *   - a sketch point / vertex (line end, arc center, lone point): that point. A vertex on the same
 *     spot counts too (a part corner sitting on a sketch corner).
 *   - a sketch line: its midpoint. An arc or circle: its center.
 *   - a sketch entity id instead of a model id (what a pick made while editing the sketch can send).
 * Returns { pickId: { s, p } | { s, e, c: "MID_POINT" | "CENTER" } | { kind } } where kind says
 * what the pick was when it is not one of the cabinet's sketch points or lines.
 */
export function matchPicksScript(pickIds, sketches) {
  for (const id of pickIds) if (!/^[A-Za-z0-9+/._-]{1,64}$/.test(id)) throw new Error("bad pick id");
  const points = [];
  const curves = [];
  for (const sketch of sketches) {
    if (!SAFE_ID.test(sketch.featureId)) continue;
    for (const pointId of sketchPointIds(sketch)) points.push(`["${sketch.featureId}", "${pointId}"]`);
    for (const curveId of sketchCurveIds(sketch)) curves.push(`["${sketch.featureId}", "${curveId}"]`);
  }
  return `function(context is Context, queries) {
  var out = {};
  var points = [${points.join(", ")}];
  var curves = [${curves.join(", ")}];
  for (var pick in [${pickIds.map((id) => `"${id}"`).join(", ")}]) {
    // a sketch entity id sent as the pick
    var hit = undefined;
    for (var row in points) {
      if (row[1] == pick && size(evaluateQuery(context, sketchEntityQuery(makeId(row[0]), EntityType.VERTEX, row[1]))) > 0) hit = { "s" : row[0], "p" : row[1] };
    }
    for (var row in curves) {
      if (hit == undefined && row[1] == pick) {
        var ce = evaluateQuery(context, sketchEntityQuery(makeId(row[0]), EntityType.EDGE, row[1]));
        if (size(ce) > 0) hit = { "s" : row[0], "e" : row[1], "c" : (evCurveDefinition(context, { "edge" : ce[0] }) is Line) ? "MID_POINT" : "CENTER" };
      }
    }
    if (hit != undefined) { out[pick] = hit; continue; }
    var pq = { "queryType" : QueryType.TRANSIENT, "transientId" : pick } as Query;
    if (size(evaluateQuery(context, pq)) == 0) { out[pick] = { "kind" : "missing" }; continue; }
    if (size(evaluateQuery(context, qEntityFilter(pq, EntityType.VERTEX))) > 0) {
      var at = evVertexPoint(context, { "vertex" : pq });
      var best = undefined;
      var bestExact = false;
      for (var row in points) {
        var found = evaluateQuery(context, sketchEntityQuery(makeId(row[0]), EntityType.VERTEX, row[1]));
        if (size(found) == 0) continue;
        var exact = transientQueriesToStrings(found[0]) == pick;
        var p = evVertexPoint(context, { "vertex" : found[0] });
        if (exact || norm(p - at) < 1e-5 * meter) {
          if (best == undefined || (exact && !bestExact)) {
            best = { "s" : row[0], "p" : row[1] };
            bestExact = exact;
          }
        }
      }
      out[pick] = best == undefined ? { "kind" : "vertex" } : best;
      continue;
    }
    if (size(evaluateQuery(context, qEntityFilter(pq, EntityType.EDGE))) > 0) {
      for (var row in curves) {
        if (hit != undefined) break;
        var ce = evaluateQuery(context, sketchEntityQuery(makeId(row[0]), EntityType.EDGE, row[1]));
        if (size(ce) > 0 && transientQueriesToStrings(ce[0]) == pick) {
          hit = { "s" : row[0], "e" : row[1], "c" : (evCurveDefinition(context, { "edge" : ce[0] }) is Line) ? "MID_POINT" : "CENTER" };
        }
      }
      out[pick] = hit == undefined ? { "kind" : "edge" } : hit;
      continue;
    }
    var kind = "face";
    if (size(evaluateQuery(context, qBodyType(qEntityFilter(pq, EntityType.BODY), BodyType.MATE_CONNECTOR))) > 0) kind = "mate connector";
    else if (size(evaluateQuery(context, qEntityFilter(pq, EntityType.BODY))) > 0) kind = "part";
    out[pick] = { "kind" : kind };
  }
  return out;
}`;
}

/** FeatureScript: world frame of a connector and of the sketch it should land with (meters). */
export function connectorFrameScript(connectorId, sketchId) {
  if (!SAFE_ID.test(connectorId) || !SAFE_ID.test(sketchId)) throw new Error("bad feature id");
  return `function(context is Context, queries) {
  var out = {};
  var mcs = qBodyType(qCreatedBy(makeId("${connectorId}"), EntityType.BODY), BodyType.MATE_CONNECTOR);
  if (size(evaluateQuery(context, mcs)) > 0) {
    var cs = evMateConnector(context, { "mateConnector" : qNthElement(mcs, 0) });
    out["c"] = [cs.origin[0] / meter, cs.origin[1] / meter, cs.origin[2] / meter];
  }
  var edges = qCreatedBy(makeId("${sketchId}"), EntityType.EDGE);
  if (size(evaluateQuery(context, edges)) > 0) {
    var pl = evOwnerSketchPlane(context, { "entity" : qNthElement(edges, 0) });
    out["o"] = [pl.origin[0] / meter, pl.origin[1] / meter, pl.origin[2] / meter];
    out["n"] = [pl.normal[0], pl.normal[1], pl.normal[2]];
    out["x"] = [pl.x[0], pl.x[1], pl.x[2]];
  }
  return out;
}`;
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * The connector's spot in the sketch's own coordinates (meters): x, y in the sketch, dz above it.
 * Null when either frame is missing.
 */
export function connectorInSketch(frames) {
  const { c, o, n, x } = frames || {};
  if (![c, o, n, x].every((v) => Array.isArray(v) && v.length === 3 && v.every((k) => typeof k === "number"))) return null;
  const d = [c[0] - o[0], c[1] - o[1], c[2] - o[2]];
  const y = cross(n, x);
  return { x: dot(d, x), y: dot(d, y), dz: dot(d, n) };
}

/**
 * The one connector Save adds: midpoint of the cabinet's front (main face) edge,
 * Z up, X to your right as you face the cabinet, Y into the cabinet (the Top
 * plane's axes for a cabinet that faces -Y).
 *
 * A mate connector on a line's MID_POINT starts with Z along the line. Checked live
 * (test doc, 2026-11-30): "Reorient secondary axis" +Y then 90 deg about Y gives
 * X = -line direction and Z = sketch normal; -Y then -90 deg gives X = +line
 * direction. The "transform" box has to be on or the turn is ignored.
 * Returns { feature: null } when a Front center connector is already on the cabinet.
 */
export function frontCenterTurn(segment, outline) {
  const ex = segment.b.x - segment.a.x;
  const ey = segment.b.y - segment.a.y;
  const points = outline.length ? outline : [segment.a, segment.b];
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  // Out of the front = away from the middle of the outline.
  let ox = ey;
  let oy = -ex;
  const mx = (segment.a.x + segment.b.x) / 2;
  const my = (segment.a.y + segment.b.y) / 2;
  if (ox * (mx - cx) + oy * (my - cy) < 0) {
    ox = -ox;
    oy = -oy;
  }
  // Your right hand, standing in front looking in: (-out) x up.
  const rx = -oy;
  const ry = ox;
  const lineGoesRight = ex * rx + ey * ry > 0;
  return lineGoesRight
    ? { secondaryAxisType: "MINUS_Y", rotationType: "ABOUT_Y", rotation: "-90 deg" }
    : { secondaryAxisType: "PLUS_Y", rotationType: "ABOUT_Y", rotation: "90 deg" };
}

export function frontCenterConnector(cabinet) {
  const features = cabinet?.features || [];
  if (features.some((feature) => feature.featureType === "mateConnector" && /^front center$/i.test(String(feature.name || "").trim()))) {
    return { feature: null };
  }
  const root = features.find(isCabinetRoot);
  const face = mainFaceEdge(root);
  if (!face?.sketchFeatureId || !face.entityId) {
    return { feature: null, warning: "No front edge was found on the Cabinet Shape, so a Front center connector was not added." };
  }
  const sketch = features.find((feature) => feature.featureId === face.sketchFeatureId);
  const segments = sketchSegments(sketch);
  const segment = segments.find((item) => item.entityId === face.entityId);
  if (!segment) {
    return { feature: null, warning: "The front edge of the Cabinet Shape is not a straight sketch line, so a Front center connector was not added." };
  }
  const outline = segments.filter((item) => !item.construction).flatMap((item) => [item.a, item.b]);
  return {
    feature: namedConnectorFeature({
      name: FRONT_CENTER_NAME,
      sketchFeatureId: face.sketchFeatureId,
      edgeId: face.entityId,
      inference: "MID_POINT",
      rootFeatureId: root.featureId,
      turn: frontCenterTurn(segment, outline),
    }),
  };
}

export function connectorSketchFor(cabinet, connectorId) {
  const feature = (cabinet?.features || []).find((item) => item.featureId === connectorId);
  if (!feature || feature.featureType !== "mateConnector") return null;
  return feature;
}

export { isSketchFeature };
