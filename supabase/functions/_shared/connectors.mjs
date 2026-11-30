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
import { isSketchFeature } from "./cabinet-graph.mjs";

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
  if (!SAFE_ID.test(sketchFeatureId) || !SAFE_POINT.test(pointId)) throw new Error("bad sketch point");
  const tokens = [
    typeName("Query"),
    { kind: "M", raw: "5" },
    word("entityType"), typeName("EntityType"), word("VERTEX"),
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
export function namedConnectorFeature({ name, sketchFeatureId, pointId, rootFeatureId }) {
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
      list("originQuery", [q(sketchPointQueryString(sketchFeatureId, pointId))]),
      enumP("entityInferenceType", "EntityInferenceType", "POINT"),
      list("secondaryOriginQuery"),
      list("originAdditionalQuery"),
      boolP("realign", false),
      list("primaryAxisQuery"),
      list("secondaryAxisQuery"),
      boolP("transform", false),
      qty("translationX", "0 in"),
      qty("translationY", "0 in"),
      qty("translationZ", "0 in"),
      enumP("rotationType", "RotationType", "ABOUT_Z"),
      qty("rotation", "0 deg"),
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
      enumP("secondaryAxisType", "MateConnectorAxisType", "PLUS_X"),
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

/**
 * FeatureScript that matches picked vertices to sketch points of the cabinet. A pick matches a
 * point when it is that sketch vertex, or sits on the same spot (a part corner on the floor line
 * counts as the sketch corner under it). Returns { pickId: { s: sketchId, p: pointId } }.
 */
export function matchPicksScript(pickIds, sketches) {
  for (const id of pickIds) if (!/^[A-Za-z0-9+/._-]{1,64}$/.test(id)) throw new Error("bad pick id");
  const rows = [];
  for (const sketch of sketches) {
    if (!SAFE_ID.test(sketch.featureId)) continue;
    for (const pointId of sketchPointIds(sketch)) rows.push(`["${sketch.featureId}", "${pointId}"]`);
  }
  return `function(context is Context, queries) {
  var out = {};
  var points = [${rows.join(", ")}];
  for (var pick in [${pickIds.map((id) => `"${id}"`).join(", ")}]) {
    var pq = { "queryType" : QueryType.TRANSIENT, "transientId" : pick } as Query;
    if (size(evaluateQuery(context, pq)) == 0) continue;
    var at = evVertexPoint(context, { "vertex" : pq });
    var best = undefined;
    var bestExact = false;
    for (var row in points) {
      var vq = sketchEntityQuery(makeId(row[0]), EntityType.VERTEX, row[1]);
      var found = evaluateQuery(context, vq);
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
    if (best != undefined) out[pick] = best;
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

export function connectorSketchFor(cabinet, connectorId) {
  const feature = (cabinet?.features || []).find((item) => item.featureId === connectorId);
  if (!feature || feature.featureType !== "mateConnector") return null;
  return feature;
}

export { isSketchFeature };
