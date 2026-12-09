import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { check as checkFs, toolNames } from "./helpers/fs-std-check.mjs";
import core, { presetTables } from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/presets/${name}`, import.meta.url), "utf8"));
const INCH = 0.0254;

function presetOf(doc, typeName, name = "Preset CTEST") {
  const parsed = core.parseShowCode(featuresToShow(doc.features, { featureStates: doc.featureStates }));
  const grouped = core.groupCabinets(parsed);
  const rows = parsed.features.filter((feature) => feature.callee).map((feature) => ({ f: feature, rows: core.buildRows(feature, presetTables), include: false }));
  core.includeFor(rows, grouped, grouped.cabinets[0].id);
  return core.generate({ name, typeName, imports: parsed.imports, version: parsed.version, features: rows, tables: presetTables, where: "other" });
}

test("a saved cabinet's variables are written at their saved values, not at the size the sketch was last drawn", () => {
  const doc = load("r55vars_steps_features.json");
  const show = featuresToShow(doc.features, { featureStates: doc.featureStates });
  // the Steps profile was last drawn 33 in tall; Height is 40 in and MidHeight 16.25 in
  const top = /skLineSegment\(sketch, "PSJSSsPfCkZU", \{ "start" : vector\(-0\.2032, ([\d.]+)\) \* meter/.exec(show);
  assert.ok(top, "the top line of the profile is in the show code");
  assert.ok(Math.abs(Number(top[1]) - 40 * INCH) < 1e-9, `top is 40 in high (${Number(top[1]) / INCH} in)`);
  const step = /skLineSegment\(sketch, "3sIL0op6tN8U", \{ "start" : vector\(-0\.6096, ([\d.]+)\)/.exec(show);
  assert.ok(Math.abs(Number(step[1]) - 11.875 * INCH) < 1e-9, "first step is at 11.875 in");
  assert.match(show, /\/\/ preset-size-model \{/, "how each size follows the variables travels with the sketch");
});

test("Steps: Height, Width, Depth and Panel are boxes that start at the saved values, and the sizes start there too", () => {
  const generated = presetOf(load("r55vars_steps_features.json"), "Steps");
  const boxes = Object.fromEntries(generated.manifest.params.map((param) => [param.label, param.default]));
  assert.equal(boxes.Height, 40);
  assert.equal(boxes.Width, 20);
  assert.equal(boxes.Depth, 24);
  assert.equal(boxes.Panel, 30);
  assert.match(generated.code, /"names" : \["height1", "height2", "height3", "height"\], "base" : \[5 \* inch, 11\.875 \* inch, 28\.125 \* inch, 40 \* inch\]/);
  assert.match(generated.code, /setVariable\(context, "Height", definition\.p\d+_lengthValue\)/);
  assert.equal(generated.manifest.problems.length, 0);
  // a size in between that no variable moves (the 5 in trim, the 8 / 16 in runs) stays fixed when Height or Depth change
  assert.match(generated.code, /"names" : \["run1", "run2", "run3", "depth"\], "base" : \[5 \* inch, 8 \* inch, 16 \* inch, 24 \* inch\], "dep" : \[\[\], \[\], \[\], \[\]\]/);
  assert.match(generated.code, /g\.dep != undefined \? g\.base\[i\] : g\.base\[i\] \* ratio/);
  assert.equal(generated.notes.some((note) => /^PROBLEM/.test(note)), false);
  const body = core.apiParameters(generated.manifest, {});
  const height = (body.parameters || body).find((param) => /_lengthValue$/.test(param.parameterId) && param.expression === "40 in");
  assert.ok(height, "an insert sends Height at 40 in");
});

test("poo has no variables: its preset is byte for byte what it was before", () => {
  const generated = presetOf(load("r55vars_poo_features.json"), "poo");
  assert.equal(generated.code, readFileSync(new URL("./fixtures/presets/r55vars_poo_golden.fs", import.meta.url), "utf8"));
});

test("a sketch the solver cannot work out is written as drawn and the save does not fail", () => {
  const doc = load("r55vars_steps_features.json");
  const sketch = doc.features.find((feature) => feature.name === "Sketch 2");
  sketch.entities[0].geometry.btType = "BTCurveGeometryCircle-115";
  const show = featuresToShow(doc.features, { featureStates: doc.featureStates });
  assert.match(show, /skLineSegment\(sketch, "PSJSSsPfCkZU"/);
  const top = /skLineSegment\(sketch, "PSJSSsPfCkZU", \{ "start" : vector\(-0\.2032, ([\d.]+)\)/.exec(show);
  assert.ok(Math.abs(Number(top[1]) - 33 * INCH) < 1e-9, "left at the drawn 33 in");
});

test("the generated Steps and poo presets and their pack use only standard-library FeatureScript (no lowerCase, no lambda in a map, no call through a map element)", () => {
  const steps = presetOf(load("r55vars_steps_features.json"), "Steps", "Preset - Steps check");
  const poo = presetOf(load("r55vars_poo_features.json"), "poo", "Preset - poo check");
  const packed = core.packPresets([steps.code, poo.code]);
  assert.equal(packed.problems.length, 0, packed.problems.join("; "));
  const extraNames = toolNames(presetTables);
  for (const [label, code] of [["Steps", steps.code], ["poo", poo.code], ["pack", packed.code]]) {
    const problems = checkFs(code, { extraNames });
    assert.deepEqual(problems, [], `${label}: ${problems.map((p) => `line ${p.line} ${p.text}`).join("; ")}`);
  }
  assert.doesNotMatch(steps.code, /lowerCase\(|function\(out\)/);
  assert.match(steps.code, /function preset\w+_varValue\(name is string, out is map, definition is map\)/);
});

test("the FeatureScript check fails on the three constructs that broke the first Steps insert", () => {
  const kinds = (code) => checkFs(code, { extraNames: [] }).map((p) => p.kind);
  assert.ok(kinds("FeatureScript 3132;\nfunction f(a is string) { return lowerCase(a); }").includes("unknown-function"));
  assert.ok(kinds('FeatureScript 3132;\nfunction f() { return {"a" : function(out) { return out; }}; }').includes("lambda"));
  assert.ok(kinds('FeatureScript 3132;\nfunction f(m is map) { var c = m["a"]; return c(1); }').includes("unknown-function"));
  assert.ok(kinds("FeatureScript 3132;\nfunction f(m is map) { return m.go(1); }").includes("map-element-call"));
  assert.deepEqual(kinds("FeatureScript 3132;\nfunction f(a is array) { return sort(a, function(x, y) { return x - y; }); }"), []);
});
