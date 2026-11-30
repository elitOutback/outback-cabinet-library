/**
 * Sketch edits that keep a copied cabinet editable.
 *
 * Geometry fields translated here are the ones in the public Onshape client
 * and the features guide:
 * - BTMSketchPoint x, y
 * - BTCurveGeometryLine pntX, pntY (dirX/dirY are a direction, not a position)
 * - circle geometry xCenter, yCenter (xDir/yDir are a direction)
 * https://github.com/onshape-public/onshape-clients/blob/master/python/test/test_part_studios_api.py
 * https://onshape-public.github.io/docs/api-adv/featureaccess/
 *
 * BACK LEFT CORNER: a sketch point whose name or entityId matches
 * "back left" wins. Otherwise the corner of the collected points at
 * minimum X and maximum Y is used. That second rule is an assumption
 * about how Eli draws base sketches on the Top plane; name the corner
 * point "Back left" to override it.
 */

const BACK_LEFT = /back[\s_-]*left/i;

function isPointEntity(entity) {
  if (!entity || typeof entity !== "object") return false;
  if (typeof entity.x !== "number" || typeof entity.y !== "number") return false;
  if (entity.geometry) return false;
  const bt = String(entity.btType || entity.typeName || "");
  if (/SketchPoint/i.test(bt)) return true;
  if (entity.isUserPoint === true) return true;
  return !entity.geometry;
}

export function collectSketchPoints(sketch) {
  const points = [];
  for (const entity of sketch?.entities || []) {
    const name = String(entity?.name || entity?.entityId || "");
    if (isPointEntity(entity)) {
      points.push({ x: entity.x, y: entity.y, name, kind: "point" });
    }
    const geometry = entity?.geometry;
    if (!geometry || typeof geometry !== "object") continue;
    if (typeof geometry.xCenter === "number" && typeof geometry.yCenter === "number") {
      points.push({ x: geometry.xCenter, y: geometry.yCenter, name, kind: "center" });
    }
    if (
      typeof geometry.pntX === "number" &&
      typeof geometry.pntY === "number" &&
      typeof geometry.dirX === "number" &&
      typeof geometry.dirY === "number"
    ) {
      const start = Number(entity.startParam ?? 0);
      const end = Number(entity.endParam ?? 1);
      points.push({
        x: geometry.pntX + geometry.dirX * start,
        y: geometry.pntY + geometry.dirY * start,
        name: `${name}.start`,
        kind: "end",
      });
      points.push({
        x: geometry.pntX + geometry.dirX * end,
        y: geometry.pntY + geometry.dirY * end,
        name: `${name}.end`,
        kind: "end",
      });
    }
  }
  return points;
}

export function findBackLeftCorner(sketch) {
  const points = collectSketchPoints(sketch);
  const named = points.find((point) => point.kind === "point" && BACK_LEFT.test(point.name));
  if (named) return { ...named, source: "named-point" };
  const anyNamed = points.find((point) => BACK_LEFT.test(point.name));
  if (anyNamed) return { ...anyNamed, source: "named" };
  if (!points.length) return null;
  let best = points[0];
  for (const point of points.slice(1)) {
    if (point.x < best.x - 1e-9 || (Math.abs(point.x - best.x) <= 1e-9 && point.y > best.y)) {
      best = point;
    }
  }
  return { ...best, source: "minX-maxY" };
}

export function sketchSizeMeters(sketch) {
  const points = collectSketchPoints(sketch).filter((point) => point.kind !== "center");
  const usable = points.length ? points : collectSketchPoints(sketch);
  if (usable.length < 2) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of usable) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  return { width: maxX - minX, depth: maxY - minY };
}

const METERS_PER_INCH = 0.0254;

export function formatInches(meters) {
  if (typeof meters !== "number" || !Number.isFinite(meters)) return null;
  const inches = meters / METERS_PER_INCH;
  const eighths = Math.round(inches * 8);
  const whole = Math.trunc(eighths / 8);
  const remainder = Math.abs(eighths % 8);
  if (remainder === 0) return `${whole}"`;
  const fraction = reduceFraction(remainder, 8);
  if (whole === 0) return `${fraction}"`;
  return `${whole} ${fraction}"`;
}

function reduceFraction(numerator, denominator) {
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const divisor = gcd(numerator, denominator);
  return `${numerator / divisor}/${denominator / divisor}`;
}

export function formatCabinetSize(sketch, features) {
  const box = sketchSizeMeters(sketch);
  const height = findHeight(features);
  const parts = [];
  if (box) {
    const width = formatInches(box.width);
    const depth = formatInches(box.depth);
    if (width) parts.push(`${width} W`);
    if (depth) parts.push(`${depth} D`);
  }
  if (height) parts.push(height);
  return parts.length ? parts.join(" × ") : "Size not on the base sketch";
}

const HEIGHT_PARAM_BY_TYPE = { BASE: "baseHeight", FULL_HEIGHT: "fullOwnHeight", UPPER: "height", CUSTOM: "height" };

/** Inches from an Onshape length expression such as "78.5*in", "35 in" or "0.6 m". */
export function expressionInches(expression) {
  const match = String(expression || "").trim().match(/^(-?\d+(?:\.\d+)?)\s*\*?\s*(in|inch|mm|cm|m|ft)?$/i);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = (match[2] || "in").toLowerCase();
  const factor = { in: 1, inch: 1, mm: 1 / 25.4, cm: 1 / 2.54, m: 1 / 0.0254, ft: 12 }[unit];
  return value * factor;
}

function findHeight(features) {
  const root = (features || []).find((feature) => feature?.featureType === "cabinetShape");
  if (!root) return null;
  const params = new Map((root.parameters || []).map((item) => [item.parameterId, item]));
  if (params.get("useJobSize")?.value === true) return "job height";
  const wanted = HEIGHT_PARAM_BY_TYPE[params.get("cabinetType")?.value];
  const item = wanted && params.get(wanted);
  if (!item) return null;
  const inches = typeof item.expression === "string" ? expressionInches(item.expression) : null;
  if (inches == null || !(inches > 0)) return item.expression ? `${item.expression.trim()} H` : null;
  return `${formatInches(inches * METERS_PER_INCH)} H`;
}

/**
 * World-to-sketch for the three default planes. This mapping is an
 * assumption. Onshape's own sketch plane id recipe is documented; the
 * axis mapping below is not, and the insert response says which plane
 * was used. Unknown planes are not translated.
 *
 * Top plane sketch uses world X/Y. Front uses world X/Z. Right uses
 * world Y/Z. If a cabinet lands mirrored, name the corner "Back left"
 * and correct the assumption in sketch-placement.mjs.
 */
export function worldToSketch(planeName, world) {
  if (!world || typeof world.x !== "number") return null;
  if (planeName === "Top") return { x: world.x, y: world.y };
  if (planeName === "Front") return { x: world.x, y: world.z };
  if (planeName === "Right") return { x: world.y, y: world.z };
  return null;
}

export function translateSketchGeometry(sketch, dx, dy) {
  const copy = structuredClone(sketch);
  for (const entity of copy.entities || []) {
    if (isPointEntity(entity)) {
      entity.x += dx;
      entity.y += dy;
    }
    const geometry = entity?.geometry;
    if (!geometry || typeof geometry !== "object") continue;
    if (typeof geometry.pntX === "number") geometry.pntX += dx;
    if (typeof geometry.pntY === "number") geometry.pntY += dy;
    if (typeof geometry.xCenter === "number") geometry.xCenter += dx;
    if (typeof geometry.yCenter === "number") geometry.yCenter += dy;
  }
  return copy;
}

function constraintIsExternal(constraint) {
  const type = String(constraint?.constraintType || "").toUpperCase();
  if (type === "FIX") return true;
  for (const param of constraint?.parameters || []) {
    const id = String(param?.parameterId || "");
    if (/^external/i.test(id)) return true;
    if (/QueryList/i.test(param?.btType || "") && id !== "sketchPlane") return true;
  }
  return false;
}

/**
 * Drop FIX and constraints that reference geometry outside the sketch
 * (origin, edges, planes). Keep local angle and size constraints,
 * including horizontal and vertical, so the box stays square but can
 * still be dragged.
 */
export function stripPositionLocks(sketch) {
  const copy = structuredClone(sketch);
  copy.constraints = (copy.constraints || []).filter((constraint) => !constraintIsExternal(constraint));
  return copy;
}

/**
 * Point the sketch at a face id in the target Part Studio.
 * The features guide says deterministicIds win over queryString on POST.
 */
export function retargetSketchPlane(sketch, planeFaceId) {
  const copy = structuredClone(sketch);
  if (!planeFaceId) return copy;
  for (const param of copy.parameters || []) {
    if (param?.parameterId !== "sketchPlane") continue;
    const queries = Array.isArray(param.queries) ? param.queries : [];
    if (!queries.length) {
      param.queries = [{ btType: "BTMIndividualQuery-138", deterministicIds: [planeFaceId] }];
    } else {
      queries[0].deterministicIds = [planeFaceId];
      if ("queryString" in queries[0]) delete queries[0].queryString;
    }
    param.btType = param.btType || "BTMParameterQueryList-148";
  }
  return copy;
}

export function readSketchPlaneId(sketch) {
  for (const param of sketch?.parameters || []) {
    if (param?.parameterId !== "sketchPlane") continue;
    const ids = param.queries?.[0]?.deterministicIds;
    if (Array.isArray(ids) && ids[0]) return ids[0];
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Placement on a mate connector (Nov 29 rework).                      */
/* ------------------------------------------------------------------ */

const EPS = 1e-6;

/** Line segments of a sketch as { entityId, a:{x,y}, b:{x,y}, construction }. */
export function sketchSegments(sketch) {
  const out = [];
  for (const entity of sketch?.entities || []) {
    const g = entity?.geometry;
    if (!g || typeof g.pntX !== "number" || typeof g.dirX !== "number") continue;
    const start = Number(entity.startParam ?? 0);
    const end = Number(entity.endParam ?? 1);
    out.push({
      entityId: String(entity.entityId || ""),
      a: { x: g.pntX + g.dirX * start, y: g.pntY + g.dirY * start },
      b: { x: g.pntX + g.dirX * end, y: g.pntY + g.dirY * end },
      construction: Boolean(entity.isConstruction),
    });
  }
  return out;
}

/**
 * Back left corner of a cabinet outline, as Eli means it: stand in front of the main face edge
 * looking at the cabinet; the back left is the far corner on your left hand.
 * Assumes the sketch normal points up (Top plane, or a mate connector on a Top-plane sketch point),
 * which is how every Cabinet Shape in Eli's documents is drawn.
 * Falls back to the minimum-X, maximum-Y corner when the face edge is not in this sketch.
 */
export function backLeftCorner(sketch, faceEntityId) {
  const segments = sketchSegments(sketch).filter((segment) => !segment.construction);
  const points = segments.flatMap((segment) => [segment.a, segment.b]);
  if (!points.length) {
    const old = findBackLeftCorner(sketch);
    return old ? { x: old.x, y: old.y, source: old.source } : null;
  }
  const face = faceEntityId ? segments.find((segment) => segment.entityId === faceEntityId) : null;
  if (!face) {
    let best = points[0];
    for (const p of points) if (p.x < best.x - EPS || (Math.abs(p.x - best.x) <= EPS && p.y > best.y)) best = p;
    return { x: best.x, y: best.y, source: "minX-maxY" };
  }
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const ex = face.b.x - face.a.x;
  const ey = face.b.y - face.a.y;
  const length = Math.hypot(ex, ey) || 1;
  let nx = ey / length;
  let ny = -ex / length;
  const mx = (face.a.x + face.b.x) / 2;
  const my = (face.a.y + face.b.y) / 2;
  if (nx * (mx - cx) + ny * (my - cy) < 0) {
    nx = -nx;
    ny = -ny;
  }
  const dx = -nx;
  const dy = -ny;
  const lx = -dy;
  const ly = dx;
  let best = null;
  for (const p of points) {
    const depth = p.x * dx + p.y * dy;
    const side = p.x * lx + p.y * ly;
    if (!best || depth > best.depth + 1e-5 || (Math.abs(depth - best.depth) <= 1e-5 && side > best.side)) {
      best = { x: p.x, y: p.y, depth, side };
    }
  }
  return { x: best.x, y: best.y, source: "face-edge" };
}

export const ORIGIN_VERTEX_QUERY = 'query = qCreatedBy(makeId("Origin"), EntityType.VERTEX);';

function qList(parameterId, queries = []) {
  return { btType: "BTMParameterQueryList-148", queries, parameterId };
}
function qEnum(parameterId, enumName, value) {
  return { btType: "BTMParameterEnum-145", namespace: "", enumName, value, parameterId };
}
function qBool(parameterId, value) {
  return { btType: "BTMParameterBoolean-144", value, parameterId };
}
function qLen(parameterId, expression) {
  return { btType: "BTMParameterQuantity-147", isInteger: false, units: "", value: 0, expression, parameterId };
}

/** The implicit mate connector Onshape puts under a sketch (copied from Eli's Sketch 1). */
export function mateConnectorSubFeature(featureId, originQuery) {
  return {
    btType: "BTMFeature-134",
    featureId,
    subFeatures: [],
    returnAfterSubfeatures: false,
    name: "Mate connector",
    suppressed: false,
    namespace: "",
    featureType: "mateConnector",
    parameters: [
      qEnum("originType", "OriginCreationType", "ON_ENTITY"),
      qList("originQuery", [originQuery]),
      qEnum("entityInferenceType", "EntityInferenceType", "POINT"),
      qList("secondaryOriginQuery"),
      qList("originAdditionalQuery"),
      qBool("realign", false),
      qList("primaryAxisQuery"),
      qList("secondaryAxisQuery"),
      qBool("transform", false),
      qLen("translationX", "0 in"),
      qLen("translationY", "0 in"),
      qLen("translationZ", "0 in"),
      qEnum("rotationType", "RotationType", "ABOUT_Z"),
      { ...qLen("rotation", "0 deg") },
      qBool("allowOwnerEntity", false),
      qBool("requireOwnerPart", false),
      qList("ownerPart"),
      qEnum("attachmentOption", "AttachmentOption", "NONE"),
      qList("attachTo"),
      qBool("specifyNormal", false),
      qLen("nx", "0"),
      qLen("ny", "0"),
      qLen("nz", "0"),
      qBool("flipPrimary", false),
      qEnum("secondaryAxisType", "MateConnectorAxisType", "PLUS_X"),
      qBool("isForSubFeature", true),
    ],
  };
}

export function mateConnectorPlaneQuery(subFeatureId) {
  return {
    btType: "BTMIndividualCreatedByQuery-137",
    filterConstruction: false,
    featureId: subFeatureId,
    entityType: "BODY",
    bodyType: "MATE_CONNECTOR",
    queryString: `query = qBodyType(qCreatedBy(id + "${subFeatureId}", EntityType.BODY), BodyType.MATE_CONNECTOR);`,
  };
}

/** How a sketch is placed: on a default plane, on its own mate connector, or on other geometry. */
/** The Top plane, as Eli's own floor plan sketches pick it. */
export const TOP_PLANE_QUERY = Object.freeze({
  btType: "BTMIndividualQuery-138",
  queryString:
    'query=qCompressed(1.0,"%B5$QueryM4Sa$entityTypeBa$EntityTypeS4$FACESb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S3.7$TopplaneOpS9$queryTypeS5$DUMMY",id);',
});

/**
 * True when the sketch sits on its own mate connector that is just the Origin with no
 * turn, offset or flip. That connector is the same as the Top plane, so the sketch
 * can go back on the Top plane without anything moving. This is the connector older
 * inserts put in every cabinet's floor plan sketch (at its back left corner).
 */
export function plainOriginMate(sketch) {
  const placement = sketchPlacement(sketch);
  if (placement.kind !== "mate") return false;
  const mate = (sketch.subFeatures || []).find((sub) => sub.featureId === placement.subFeatureId);
  const param = (id) => (mate?.parameters || []).find((item) => item.parameterId === id);
  if (param("originType")?.value !== "ON_ENTITY") return false;
  const origin = param("originQuery")?.queries || [];
  if (origin.length !== 1 || !/makeId\("Origin"\)/.test(String(origin[0]?.queryString || ""))) return false;
  if (param("realign")?.value === true || param("flipPrimary")?.value === true) return false;
  const axis = param("secondaryAxisType")?.value;
  if (axis && axis !== "PLUS_X") return false;
  for (const id of ["secondaryOriginQuery", "originAdditionalQuery", "primaryAxisQuery", "secondaryAxisQuery"]) {
    if ((param(id)?.queries || []).length) return false;
  }
  if (param("transform")?.value === true) {
    for (const id of ["translationX", "translationY", "translationZ", "rotation"]) {
      const text = String(param(id)?.expression ?? "0").trim();
      if (!/^-?0*(\.0*)?\s*(in|mm|m|cm|ft|deg|rad)?$/.test(text)) return false;
    }
  }
  return true;
}

/** Same sketch on the Top plane, without its Origin mate connector (see plainOriginMate). */
export function moveSketchToTopPlane(sketch) {
  const placement = sketchPlacement(sketch);
  const copy = structuredClone(sketch);
  copy.subFeatures = (copy.subFeatures || []).filter((sub) => sub.featureId !== placement.subFeatureId);
  for (const item of copy.parameters || []) {
    if (item.parameterId === "sketchPlane") item.queries = [structuredClone(TOP_PLANE_QUERY)];
  }
  return copy;
}

export function sketchPlacement(sketch) {
  const plane = (sketch?.parameters || []).find((param) => param?.parameterId === "sketchPlane");
  const query = plane?.queries?.[0] || null;
  const subs = sketch?.subFeatures || [];
  if (query?.featureId && subs.some((sub) => sub.featureId === query.featureId && sub.featureType === "mateConnector")) {
    return { kind: "mate", subFeatureId: query.featureId, query };
  }
  const text = String(query?.queryString || "");
  for (const name of ["Top", "Front", "Right"]) {
    if (text.includes(`S3.7$${name}planeOp`) || text.includes(`S5.7$${name}planeOp`) || text.includes(`makeId("${name}")`) || text.includes(`$${name}planeOp`)) {
      return { kind: "plane", planeName: name, query };
    }
  }
  return { kind: "other", query };
}

/**
 * Outward direction of the cabinet's main face edge in the sketch (unit x, y), the way you would
 * stand to look at the front. Null when the face edge is not in this sketch.
 */
export function frontNormal(sketch, faceEntityId) {
  const segments = sketchSegments(sketch).filter((segment) => !segment.construction);
  const points = segments.flatMap((segment) => [segment.a, segment.b]);
  const face = faceEntityId ? segments.find((segment) => segment.entityId === faceEntityId) : null;
  if (!face || !points.length) return null;
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const ex = face.b.x - face.a.x;
  const ey = face.b.y - face.a.y;
  const length = Math.hypot(ex, ey) || 1;
  let nx = ey / length;
  let ny = -ex / length;
  const mx = (face.a.x + face.b.x) / 2;
  const my = (face.a.y + face.b.y) / 2;
  if (nx * (mx - cx) + ny * (my - cy) < 0) {
    nx = -nx;
    ny = -ny;
  }
  return { x: nx, y: ny };
}

/**
 * Shaded-view matrix (12 numbers) looking at the cabinet from the front, a little from its left
 * and from above, like Onshape's isometric. `front` is the outward front direction in world X/Y.
 */
export function cabinetViewMatrix(front) {
  const f = front && Math.hypot(front.x, front.y) > 1e-9 ? front : { x: 0, y: -1 };
  const len = Math.hypot(f.x, f.y);
  const fx = f.x / len;
  const fy = f.y / len;
  // viewer's left when facing the cabinet front is the cabinet's left: rotate front by -90 degrees
  const lx = fy;
  const ly = -fx;
  let v = [fx + 0.6 * -lx, fy + 0.6 * -ly, 0.75];
  const vn = Math.hypot(...v);
  v = v.map((k) => k / vn);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  let x = cross([0, 0, 1], v);
  const xn = Math.hypot(...x);
  x = x.map((k) => k / xn);
  const y = cross(v, x);
  const r = (n) => Number(n.toFixed(4));
  return [...x.map(r), 0, ...y.map(r), 0, ...v.map(r), 0].join(",");
}
