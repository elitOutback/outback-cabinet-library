// Round 56 (Dec 9 2026): Onshape's own defaults for plain features, and arcs / circles through the solver, the converter and the size plan.
// No Onshape calls.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import core, { presetTables } from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";
import { check as checkFs, toolNames } from "./helpers/fs-std-check.mjs";

const IN = 0.0254;
const read = (name) => JSON.parse(readFileSync(new URL(`./fixtures/presets/${name}`, import.meta.url), "utf8"));
const stdFeatures = JSON.parse(readFileSync(new URL("./fixtures/fs_std_features.json", import.meta.url), "utf8"));

function rowsOf(show, name) {
  const parsed = core.parseShowCode(show);
  return core.buildRows(parsed.features.find((feature) => feature.name === name), presetTables);
}
const changed = (rows) => rows.filter(core.isChangedFromDefault).map((row) => row.key).sort();

// the back line of the Steps side profile drawn as an arc (bulge in inches; negative = a scribe cut into the cabinet)
function arcSteps(bulge, radius) {
  const doc = read("r55vars_steps_features.json");
  const sketch = doc.features.find((feature) => feature.name === "Sketch 2");
  const chord = 28, sag = Math.abs(bulge), r = (chord * chord / 4 + sag * sag) / (2 * sag), yMid = 19;
  const xCenter = bulge - Math.sign(bulge) * r;
  const a0 = Math.atan2(33 - yMid, -xCenter), a1 = Math.atan2(5 - yMid, -xCenter), aMid = Math.atan2(0, bulge - xCenter), two = 2 * Math.PI;
  const ccwSweep = ((a1 - a0) % two + two) % two, ccw = ((aMid - a0) % two + two) % two < ccwSweep;
  const index = sketch.entities.findIndex((entity) => entity.entityId === "TBb4lI5pEivT");
  sketch.entities[index] = {
    btType: "BTMSketchCurveSegment-155", entityId: "TBb4lI5pEivT", isConstruction: false, centerId: "TBb4lI5pEivT.center",
    startParam: ccw ? a0 : -a0, endParam: ccw ? a0 + ccwSweep : -a0 + (two - ccwSweep),
    geometry: { btType: "BTCurveGeometryCircle-115", xCenter: xCenter * IN, yCenter: yMid * IN, radius: r * IN, xDir: 1, yDir: 0, clockwise: !ccw },
  };
  sketch.constraints = sketch.constraints.filter((c) => !(c.constraintType === "VERTICAL" && c.parameters.some((p) => p.value === "TBb4lI5pEivT")));
  sketch.constraints.push({ constraintType: "VERTICAL", parameters: [{ parameterId: "localFirst", value: "TBb4lI5pEivT.start" }, { parameterId: "localSecond", value: "TBb4lI5pEivT.end" }] });
  if (radius) sketch.constraints.push({ constraintType: "RADIUS", parameters: [{ parameterId: "localFirst", value: "TBb4lI5pEivT" }, { parameterId: "length", expression: radius }] });
  return doc;
}
function generate(show, typeName) {
  const parsed = core.parseShowCode(show), groups = core.groupCabinets(parsed);
  const features = parsed.features.filter((feature) => feature.callee).map((feature) => ({ f: feature, rows: core.buildRows(feature, presetTables), include: false }));
  core.includeFor(features, groups, groups.cabinets[0].id);
  return core.generate({ name: "Preset CTEST", typeName, imports: parsed.imports, version: parsed.version, features, tables: presetTables, where: "other" });
}
function sizesOf(notes) { const sizes = {}; const re = /cTEST_(\w+) \((-?[\d.]+) in\)/g; let m; while ((m = re.exec(notes.join("\n")))) sizes[m[1]] = Number(m[2]); return sizes; }
function entry(line, key) {
  const at = line.indexOf(`"${key}" : `); let depth = 0, i = at + key.length + 5; const start = i;
  for (; i < line.length; i++) { const ch = line[i]; if ("([{".includes(ch)) depth++; else if (")]}".includes(ch)) { if (depth === 0) break; depth--; } else if (ch === "," && depth === 0) break; }
  return line.slice(start, i).trim();
}
function evalFs(text, sizes) {
  const js = text.replace(/presetCTEST_mir\(([\s\S]*), p\d+_mirProfOn, 0 \* inch\)$/, "$1").replace(/presetSizes\["(\w+)"\]/g, (m, k) => `(${sizes[k] * IN})`)
    .replace(/\binch\b/g, String(IN)).replace(/\bmeter\b/g, "1").replace(/\bsqrt\(/g, "Math.sqrt(").replace(/\bvector\(/g, "V(");
  return new Function("V", `return (${js});`)((a, b) => [a, b]);
}

test("Onshape defaults: the Storage Console extrudes list only the values changed from the default", () => {
  const show = featuresToShow(read("r56_storage_console_features.json"), {});
  const extrude1 = rowsOf(show, "Extrude 1");
  assert.equal(extrude1.length, 50);
  assert.deepEqual(changed(extrude1), ["endBound", "operationType", "oppositeDirection"]);
  assert.deepEqual(changed(rowsOf(show, "Extrude 2")), ["depth"]);
  assert.ok(extrude1.find((row) => row.key === "secondDirectionDepth").offByToggle, "a value behind a switch that is off is marked");
  assert.ok(presetTables.defaults.fillet && presetTables.shownWhen.chamfer && presetTables.defaults.linearPattern);
});

test("the converter writes a solved scribe arc and the arc's ties; the preset draws it from the sizes and keeps its bulge", () => {
  const doc = arcSteps(-1);
  const show = featuresToShow(doc.features, { featureStates: doc.featureStates });
  assert.match(show, /skArc\(sketch, "TBb4lI5pEivT", \{ "start" : vector\(0, 1\.016\) \* meter/);
  assert.match(show, /\/\/ preset-sketch-ties \[.*\["VERTICAL",\["TBb4lI5pEivT\.start","TBb4lI5pEivT\.end"\],null\]/);
  const result = generate(show, "scribe");
  const line = result.code.split("\n").find((l) => /skArc\(sketch, "TBb4lI5pEivT"/.test(l));
  assert.match(line, /presetSizes\["height"\]/);
  const sizes = sizesOf(result.notes), taller = { ...sizes, height: sizes.height + 6 };
  const s0 = evalFs(entry(line, "start"), sizes), m0 = evalFs(entry(line, "mid"), sizes);
  const s1 = evalFs(entry(line, "start"), taller), m1 = evalFs(entry(line, "mid"), taller), e1 = evalFs(entry(line, "end"), taller);
  assert.ok(Math.abs(s1[1] / IN - 46) < 1e-6);
  assert.ok(Math.abs((m1[0] - s1[0]) - (m0[0] - s0[0])) < 1e-9, "same bulge");
  assert.ok(Math.abs(m1[1] - (s1[1] + e1[1]) / 2) < 1e-9, "middle half way");
  assert.deepEqual(checkFs(result.code, { extraNames: toolNames(presetTables).concat(stdFeatures, ["transform"]) }), []);
});

test("with a fixed radius dimension the arc bends to that radius at any size", () => {
  const doc = arcSteps(-1, "98.5 in");
  const result = generate(featuresToShow(doc.features, { featureStates: doc.featureStates }), "radius");
  const line = result.code.split("\n").find((l) => /skArc\(sketch, "TBb4lI5pEivT"/.test(l));
  assert.match(line, /sqrt\(98\.5 \* inch \* 98\.5 \* inch/);
  const sizes = sizesOf(result.notes), taller = { ...sizes, height: sizes.height + 6 };
  const circle = core.vsCircleOf3(evalFs(entry(line, "start"), taller), evalFs(entry(line, "mid"), taller), evalFs(entry(line, "end"), taller));
  assert.ok(Math.abs(circle.r / IN - 98.5) < 1e-6);
});

test("a hole keeps its size and its distance from the line it is dimensioned to", () => {
  const doc = read("r55vars_steps_features.json");
  const sketch = doc.features.find((feature) => feature.name === "Sketch 2");
  sketch.entities.push({ btType: "BTMSketchCurve-4", entityId: "hole1", isConstruction: false, centerId: "hole1.center", geometry: { btType: "BTCurveGeometryCircle-115", xCenter: -4 * IN, yCenter: 12 * IN, radius: 0.75 * IN, xDir: 1, yDir: 0, clockwise: false } });
  sketch.constraints.push({ constraintType: "DIAMETER", parameters: [{ parameterId: "localFirst", value: "hole1" }, { parameterId: "length", expression: "1.5 in" }] });
  sketch.constraints.push({ constraintType: "DISTANCE", parameters: [{ parameterId: "localFirst", value: "hole1" }, { parameterId: "localSecond", value: "TBb4lI5pEivT" }, { parameterId: "direction", value: "MINIMUM" }, { parameterId: "length", expression: "4 in" }] });
  const result = generate(featuresToShow(doc.features, {}), "hole");
  const line = result.code.split("\n").find((l) => /skCircle\(sketch, "hole1"/.test(l));
  assert.match(line, /"radius" : 0\.01905 \* meter/);
  assert.match(line, /\(0 \* inch - 4 \* inch\)/);
});

test("the solver works out circles with tangent / concentric / diameter tied to a variable", () => {
  const variable = { featureType: "assignVariable", featureId: "v1", name: "D", parameters: [{ parameterId: "name", value: "D" }, { parameterId: "variableType", value: "LENGTH" }, { parameterId: "lengthValue", expression: "2 in" }] };
  const sketch = { featureType: "newSketch", featureId: "SK", name: "S", entities: [
    { entityId: "base", geometry: { btType: "BTCurveGeometryLine-117", pntX: 0, pntY: 0, dirX: 1, dirY: 0 }, startParam: 0, endParam: 0.5 },
    { entityId: "c1", btType: "BTMSketchCurve-4", geometry: { btType: "BTCurveGeometryCircle-115", xCenter: 0.2, yCenter: 0.03, radius: 0.02, xDir: 1, yDir: 0, clockwise: false } },
    { entityId: "c2", btType: "BTMSketchCurve-4", geometry: { btType: "BTCurveGeometryCircle-115", xCenter: 0.21, yCenter: 0.03, radius: 0.01, xDir: 1, yDir: 0, clockwise: false } },
  ], constraints: [
    { constraintType: "HORIZONTAL", parameters: [{ parameterId: "localFirst", value: "base" }] },
    { constraintType: "DIAMETER", parameters: [{ parameterId: "localFirst", value: "c1" }, { parameterId: "length", expression: "#D" }] },
    { constraintType: "TANGENT", parameters: [{ parameterId: "localFirst", value: "c1" }, { parameterId: "localSecond", value: "base" }] },
    { constraintType: "CONCENTRIC", parameters: [{ parameterId: "localFirst", value: "c1" }, { parameterId: "localSecond", value: "c2" }] },
  ] };
  const solved = core.solveVariableSketches([variable, sketch]).sketches.SK;
  assert.ok(solved && solved.ok);
  assert.ok(Math.abs(solved.circles.c1.radius / IN - 1) < 1e-6);
  assert.ok(Math.abs(solved.circles.c1.center[1] - solved.ends.base[0][1] - solved.circles.c1.radius) < 1e-9);
  assert.deepEqual(solved.circles.c2.center, solved.circles.c1.center);
});

test("a solver guess declared after the constraint block (Show code form) is copied into the sketch once, not twice", () => {
  const show = readFileSync(new URL("./fixtures/presets/r56_storage_console_real_show.txt", import.meta.url), "utf8");
  const sketches = core.parseShowCode(show).features.filter((feature) => feature.sketch).map((feature) => feature.sketch);
  assert.ok(sketches.length >= 3, "the Storage Console sketches are read");
  for (const sketch of sketches) {
    assert.equal(/initialGuess\w*\s*=/.test(sketch.body), false, "the original declaration is gone from the body");
    assert.equal(sketch.guessDecls.length, 1, "one local copy");
    assert.match(sketch.body, /skSetInitialGuess\(sketch, initialGuess\w+\)/);
  }
});
