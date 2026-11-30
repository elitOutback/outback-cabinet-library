import test from "node:test";
import assert from "node:assert/strict";
import { cabinetViewMatrix } from "../supabase/functions/_shared/sketch-placement.mjs";

const rows = (m) => { const n = m.split(",").map(Number); return [n.slice(0, 3), n.slice(4, 7), n.slice(8, 11)]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

test("cabinet picture looks at the cabinet's front, from above, upright", () => {
  for (const front of [{ x: -1, y: 0 }, { x: 0, y: -1 }, { x: 0.6, y: 0.8 }, null]) {
    const [x, y, v] = rows(cabinetViewMatrix(front));
    for (const r of [x, y, v]) assert.ok(Math.abs(dot(r, r) - 1) < 1e-3, "unit rows");
    assert.ok(Math.abs(dot(x, y)) < 1e-3 && Math.abs(dot(x, v)) < 1e-3, "square");
    assert.ok(v[2] > 0.3, "eye above the cabinet");
    assert.ok(y[2] > 0, "up is up");
    const f = front || { x: 0, y: -1 };
    assert.ok(v[0] * f.x + v[1] * f.y > 0.5, "eye on the front side");
  }
});
