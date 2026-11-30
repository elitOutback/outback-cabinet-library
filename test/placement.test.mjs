import assert from "node:assert/strict";
import test from "node:test";
import {
  findBackLeftCorner,
  formatCabinetSize,
  formatInches,
  stripPositionLocks,
  translateSketchGeometry,
  worldToSketch,
} from "../supabase/functions/_shared/sketch-placement.mjs";

test("inches are shown to the nearest eighth", () => {
  assert.equal(formatInches(36 * 0.0254), '36"');
  assert.equal(formatInches(36.5 * 0.0254), '36 1/2"');
  assert.equal(formatInches(0.125 * 0.0254), '1/8"');
});

test("named back left wins over the bounding corner", () => {
  const sketch = {
    entities: [
      { btType: "BTMSketchPoint-158", name: "Back left", x: 5, y: 5 },
      { btType: "BTMSketchPoint-158", name: "other", x: 0, y: 9 },
    ],
  };
  assert.equal(findBackLeftCorner(sketch).source, "named-point");
  assert.equal(findBackLeftCorner(sketch).x, 5);
});

test("without a named corner, back left is minimum X and maximum Y", () => {
  const sketch = {
    entities: [
      { btType: "BTMSketchPoint-158", name: "a", x: 1, y: 0 },
      { btType: "BTMSketchPoint-158", name: "b", x: 0, y: 2 },
      { btType: "BTMSketchPoint-158", name: "c", x: 0, y: 1 },
    ],
  };
  const corner = findBackLeftCorner(sketch);
  assert.equal(corner.source, "minX-maxY");
  assert.equal(corner.x, 0);
  assert.equal(corner.y, 2);
});

test("translation moves positions and leaves line direction alone", () => {
  const moved = translateSketchGeometry({
    entities: [
      { btType: "BTMSketchPoint-158", x: 1, y: 2 },
      {
        btType: "BTMSketchCurveSegment-155",
        startParam: 0,
        endParam: 1,
        geometry: { btType: "BTCurveGeometryLine-117", pntX: 1, pntY: 2, dirX: 0.5, dirY: 0 },
      },
      {
        btType: "BTMSketchCurve-4",
        geometry: { btType: "BTCurveGeometryCircle-115", xCenter: 1, yCenter: 2, xDir: 1, yDir: 0, radius: 0.2 },
      },
    ],
  }, 3, -1);
  assert.equal(moved.entities[0].x, 4);
  assert.equal(moved.entities[0].y, 1);
  assert.equal(moved.entities[1].geometry.pntX, 4);
  assert.equal(moved.entities[1].geometry.dirX, 0.5);
  assert.equal(moved.entities[2].geometry.xCenter, 4);
  assert.equal(moved.entities[2].geometry.xDir, 1);
  assert.equal(moved.entities[2].geometry.radius, 0.2);
});

test("position locks drop and internal dimensions stay", () => {
  const sketch = stripPositionLocks({
    constraints: [
      { constraintType: "FIX", parameters: [] },
      { constraintType: "HORIZONTAL", parameters: [{ parameterId: "localFirst", value: "line" }] },
      { constraintType: "DISTANCE", parameters: [{ parameterId: "externalSecond", btType: "BTMParameterQueryList-148" }] },
      { constraintType: "ANGLE", parameters: [{ parameterId: "localFirst" }, { parameterId: "localSecond" }] },
    ],
  });
  assert.deepEqual(sketch.constraints.map((constraint) => constraint.constraintType), ["HORIZONTAL", "ANGLE"]);
});

test("default plane mapping is only Top, Front, and Right", () => {
  assert.deepEqual(worldToSketch("Top", { x: 1, y: 2, z: 3 }), { x: 1, y: 2 });
  assert.deepEqual(worldToSketch("Front", { x: 1, y: 2, z: 3 }), { x: 1, y: 3 });
  assert.deepEqual(worldToSketch("Right", { x: 1, y: 2, z: 3 }), { x: 2, y: 3 });
  assert.equal(worldToSketch("Custom", { x: 1, y: 2, z: 3 }), null);
});

test("size label uses the sketch box and the height for the cabinet type", () => {
  const sketch = {
    entities: [
      { btType: "BTMSketchPoint-158", x: 0, y: 0 },
      { btType: "BTMSketchPoint-158", x: 36 * 0.0254, y: 24 * 0.0254 },
    ],
  };
  const shape = (type, extra = []) => [{
    featureType: "cabinetShape",
    parameters: [{ parameterId: "cabinetType", value: type }, { parameterId: "baseHeight", expression: "34.5 in" }, { parameterId: "fullOwnHeight", expression: "78.5*in" }, ...extra],
  }];
  assert.equal(formatCabinetSize(sketch, shape("BASE")), '36" W × 24" D × 34 1/2" H');
  assert.equal(formatCabinetSize(sketch, shape("FULL_HEIGHT")), '36" W × 24" D × 78 1/2" H');
  assert.equal(formatCabinetSize(sketch, shape("BASE", [{ parameterId: "useJobSize", value: true }])), '36" W × 24" D × job height');
});
