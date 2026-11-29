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

function findHeight(features) {
  for (const feature of features || []) {
    for (const param of feature?.parameters || []) {
      const id = `${param.parameterId || ""} ${param.parameterName || ""}`;
      if (!/height|tall/i.test(id)) continue;
      if (typeof param.expression === "string" && param.expression.trim()) {
        return param.expression.trim();
      }
      if (typeof param.value === "number") {
        const inches = formatInches(param.value);
        if (inches) return `${inches} H`;
      }
    }
  }
  return null;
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
