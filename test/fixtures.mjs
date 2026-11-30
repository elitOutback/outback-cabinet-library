/**
 * Small made-up Part Studios shaped like Eli's (no real job data in this public repo).
 * Query strings use Onshape's qCompressed plain form, built by q() below.
 */
import { deflateSync } from "node:zlib";

export const TOOLS_DOC = "b6e7aa5deac080bf6c6f7868";
export const CASE_EL = "2683a63ca8d4d487160b73ae";
export const OPEN_EL = "ef4ac5ea80b64898abf5b338";
export const CASE_MV = "7ae3d929fd6b225eee674eb4";
export const OPEN_MV = "d1b1b6b777e641c1a1843dca";
export const LOCAL_CASE = `e${CASE_EL}::m${CASE_MV}`;
export const LOCAL_OPEN = `e${OPEN_EL}::m${OPEN_MV}`;
const IN = 0.0254;

const hex = (n) => n.toString(16);
const str = (text) => `S${hex(text.length)}$${text}`;

/** Plain-form query: one sketch entity (or created body) of a feature. */
export function q(featureId, { entity = "EDGE", op = "wireOp", sketchEntityId = null } = {}) {
  const entries = [
    `${str("entityType")}B${hex("EntityType".length)}$EntityType${str(entity)}`,
    `${str("historyType")}${str("CREATION")}`,
    `${str("operationId")}B2$IdA1S${hex(featureId.length)}.${hex(op.length)}$${featureId}${op}`,
  ];
  if (sketchEntityId) entries.push(`${str("queryType")}${str("SKETCH_ENTITY")}`, `${str("sketchEntityId")}${str(sketchEntityId)}`);
  return `query=qCompressed(1.0,"%B5$QueryM${hex(entries.length)}${entries.join("")}",id);`;
}

export function deflated(queryString) {
  const body = queryString.match(/^query=qCompressed\(1\.0,"([\s\S]*)",id\);$/)[1];
  return `query=qCompressed(1.0,"&${hex(body.length)}$${deflateSync(Buffer.from(body)).toString("base64")}",id);`;
}

export function queryParam(parameterId, queryStrings, deterministicIds = []) {
  return {
    btType: "BTMParameterQueryList-148",
    parameterId,
    queries: queryStrings.map((queryString) => ({ btType: "BTMIndividualQuery-138", queryString, deterministicIds })),
  };
}

const enumParam = (parameterId, value, namespace, enumName) => ({ btType: "BTMParameterEnum-145", parameterId, value, namespace, enumName });
const boolParam = (parameterId, value) => ({ btType: "BTMParameterBoolean-144", parameterId, value });
const stringParam = (parameterId, value) => ({ btType: "BTMParameterString-149", parameterId, value });

function line(entityId, ax, ay, bx, by) {
  const length = Math.hypot(bx - ax, by - ay);
  return {
    btType: "BTMSketchCurveSegment-155",
    entityId,
    startPointId: `${entityId}.start`,
    endPointId: `${entityId}.end`,
    startParam: 0,
    endParam: length,
    geometry: { btType: "BTCurveGeometryLine-117", pntX: ax, pntY: ay, dirX: (bx - ax) / length, dirY: (by - ay) / length },
  };
}

/** Rectangle sketch on the Top plane, x0..x1 by y0..y1 inches; "front" is the y0 side. */
export function rectSketch(featureId, name, [x0, y0, x1, y1], plane = 'query = qCreatedBy(makeId("Top"), EntityType.FACE);') {
  return {
    btType: "BTMSketch-151",
    featureType: "newSketch",
    featureId,
    name,
    parameters: [{ btType: "BTMParameterQueryList-148", parameterId: "sketchPlane", queries: [{ btType: "BTMIndividualQuery-138", queryString: plane, deterministicIds: ["JDC"] }] }],
    entities: [
      line(`${featureId}front`, x0 * IN, y0 * IN, x1 * IN, y0 * IN),
      line(`${featureId}right`, x1 * IN, y0 * IN, x1 * IN, y1 * IN),
      line(`${featureId}back`, x1 * IN, y1 * IN, x0 * IN, y1 * IN),
      line(`${featureId}left`, x0 * IN, y1 * IN, x0 * IN, y0 * IN),
    ],
    constraints: [],
    subFeatures: [],
  };
}

export function jobSettings(featureId = "FjobSettings0000_0", rooms = ["Gooseneck", "Main"]) {
  return {
    btType: "BTMFeature-134",
    featureType: "cabinetJobSettings",
    featureId,
    name: "Job Settings",
    namespace: LOCAL_CASE,
    parameters: [{
      btType: "BTMParameterArray-2025",
      parameterId: "rooms",
      items: rooms.map((roomName) => ({ btType: "BTMArrayParameterItem-1843", parameters: [stringParam("roomName", roomName)] })),
    }],
  };
}

export function roomRefQuery(jobSettingsId, index) {
  return q(jobSettingsId, { entity: "BODY", op: `markerPart${index}plateextrude` });
}

export function shape(featureId, sketchId, { name = "Sink base", type = "BASE", roomIndex = null, jobId = "FjobSettings0000_0", leaveOutBottom = false } = {}) {
  return {
    btType: "BTMFeature-134",
    featureType: "cabinetShape",
    featureId,
    name: "#cabLabel Cabinet Shape",
    namespace: LOCAL_CASE,
    parameters: [
      queryParam("plan", [q(sketchId, { entity: "FACE", op: "wireOp", sketchEntityId: `${sketchId}front` })]),
      queryParam("faces", [q(sketchId, { sketchEntityId: `${sketchId}front` })], ["JKL"]),
      queryParam("roomRef", roomIndex == null ? [] : [roomRefQuery(jobId, roomIndex)]),
      stringParam("roomTyped", ""),
      stringParam("cabinetName", name),
      enumParam("cabinetType", type, LOCAL_CASE, "CabinetType"),
      boolParam("leaveOutBottom", leaveOutBottom),
    ],
  };
}

export function childFeature(featureId, featureType, refIds, { namespace = LOCAL_CASE, name, extra = [] } = {}) {
  return {
    btType: "BTMFeature-134",
    featureType,
    featureId,
    name: name || `#cabLabel ${featureType}`,
    namespace,
    parameters: [queryParam("entities", refIds.map((id) => deflated(q(id, { entity: "FACE", op: "extrude" })))), ...extra],
  };
}

/**
 * Two cabinets after Job Settings. Cabinet 1 has a face frame, an obstacle drawn on a sketch that
 * sits on a cabinet face (Sketch 14 style), and a drawer that depends on both; the old grouping cut
 * the cabinet in two at that second sketch.
 */
export function jobFeatures() {
  const sketchOnFace = rectSketch("FsketchB00000000_3", "Sketch 14", [0, 0, 10, 4], q("FshapeA000000000_1", { entity: "FACE", op: "side1extrude" }));
  return [
    jobSettings(),
    rectSketch("FsketchA00000000_1", "Sketch 11", [-40, 20, -16, 43]),
    shape("FshapeA000000000_1", "FsketchA00000000_1", { roomIndex: 1, leaveOutBottom: true }),
    childFeature("FframeA000000000_2", "cabinetFaceFrame", ["FshapeA000000000_1"]),
    sketchOnFace,
    childFeature("FobstacleA000000_3", "cabinetObstacle", ["FsketchB00000000_3", "FshapeA000000000_1"]),
    childFeature("FdrawerA00000000_4", "cabinetDoorOrDrawer", ["FframeA000000000_2", "FobstacleA000000_3"], {
      namespace: LOCAL_OPEN,
      extra: [enumParam("frontType", "DRAWER", LOCAL_OPEN, "FrontType")],
    }),
    rectSketch("FsketchC00000000_5", "Sketch 12", [0, 0, 30, 24]),
    shape("FshapeC000000000_5", "FsketchC00000000_5", { name: "Tall pantry", type: "FULL_HEIGHT", roomIndex: 0 }),
  ];
}

/** Trimmed featurespecs for the made-up tools, in the shape the featurespecs call returns. */
export function specs() {
  const enumSpec = (parameterId, parameterName, enumName, defaultValue, options, optionNames) => ({
    btType: "BTParameterSpecEnum-171",
    parameterId,
    parameterName,
    enumName,
    defaultValue: { btType: "BTMParameterEnum-145", parameterId, enumName, value: defaultValue },
    options,
    optionNames,
  });
  const boolSpec = (parameterId, parameterName, value) => ({
    btType: "BTParameterSpecBoolean-170",
    parameterId,
    parameterName,
    defaultValue: { btType: "BTMParameterBoolean-144", parameterId, value },
  });
  return [{
    featureSpecs: [
      {
        featureType: "cabinetShape",
        featureTypeName: "Cabinet Shape",
        parameters: [
          enumSpec("cabinetType", "Cabinet type", "CabinetType", "BASE", ["BASE", "FULL_HEIGHT"], ["Base", "Full height"]),
          boolSpec("leaveOutBottom", "Leave out bottom", false),
        ],
      },
      {
        featureType: "cabinetDoorOrDrawer",
        featureTypeName: "Door / Drawer",
        parameters: [enumSpec("frontType", "Front type", "FrontType", "DOOR", ["DOOR", "DRAWER"], ["Door", "Drawer"])],
      },
    ],
  }];
}
