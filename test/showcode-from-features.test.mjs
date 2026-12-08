import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import core, { presetTables } from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";

const featuresPath = new URL("./fixtures/presets/r55one_ps2_15cabinets_features.json", import.meta.url);
const groupsPath = new URL("./fixtures/presets/r55one_ps2_15cabinets_groups.json", import.meta.url);
const featuresDoc = JSON.parse(readFileSync(featuresPath, "utf8"));
const groups = JSON.parse(readFileSync(groupsPath, "utf8"));

test("the adapter matches json_to_showcode.py on Eli's 15-cabinet Part Studio", () => {
  const out = join(tmpdir(), "outback-showcode.txt");
  const py = spawnSync("python3", [new URL("../scripts/json_to_showcode.py", import.meta.url).pathname, featuresPath.pathname, out], { encoding: "utf8" });
  assert.equal(py.status, 0, py.stderr);
  const js = featuresToShow(featuresDoc.features);
  assert.equal(js, readFileSync(out, "utf8"));
});

test("sketch dimension expressions and drawing calls are kept", () => {
  const show = featuresToShow([{
    featureId: "Fsk",
    name: "Plan",
    featureType: "newSketch",
    parameters: [{ btType: "BTMParameterQueryList-148", parameterId: "sketchPlane", queries: [] }],
    entities: [{
      btType: "BTMSketchCurveSegment-155",
      entityId: "line1",
      isConstruction: false,
      startParam: 0,
      endParam: 1,
      geometry: { btType: "BTCurveGeometryLine-3", pntX: 0, pntY: 0, dirX: 0.9144, dirY: 0 },
    }],
  }]);
  assert.match(show, /skLineSegment\(sketch, "line1"/);
  assert.match(show, /skSolve\(sketch\)/);
});

test("the 15-cabinet features JSON groups into the saved cabinets, and each preset has no PROBLEM", () => {
  const parsed = core.parseShowCode(featuresToShow(featuresDoc.features));
  const grouped = core.groupCabinets(parsed);
  assert.equal(grouped.cabinets.length, 15);
  const shared = "FX4sWObroM8fu1e_1";
  let exact = 0;
  const diffs = [];
  for (const expected of groups.cabinets) {
    const mine = grouped.cabinets.find((cabinet) => cabinet.id === expected.id);
    assert.ok(mine, expected.name);
    const extra = mine.fids.filter((id) => !expected.ids.includes(id));
    const missing = expected.ids.filter((id) => !mine.fids.includes(id));
    if (!extra.length && !missing.length) exact += 1;
    else diffs.push({ name: mine.pickLabel, extra, missing });
  }
  assert.equal(exact, 13);
  assert.deepEqual(diffs.map((row) => row.extra), [[shared], [shared]]);
  assert.deepEqual(diffs.map((row) => row.missing), [[], []]);
  const map = {};
  for (const id of Object.values(presetTables.studios)) {
    map[id] = { documentId: "52b729297d7bedfdf422e4c7", versionId: "111111111111111111111111", microversion: "444444444444444444444444", elementId: id };
  }
  for (const cabinet of grouped.cabinets) {
    const rows = parsed.features.filter((feature) => feature.callee).map((feature) => ({
      f: feature,
      rows: core.buildRows(feature, presetTables),
      include: false,
    }));
    core.includeFor(rows, grouped, cabinet.id);
    const generated = core.generate({
      name: `Preset C${cabinet.ordinal}`,
      typeName: cabinet.name || "Cabinet",
      imports: parsed.imports,
      version: parsed.version,
      features: rows,
      tables: presetTables,
      where: "other",
      toolImports: map,
    });
    assert.equal(generated.notes.some((note) => /^PROBLEM/.test(note)), false, cabinet.pickLabel);
    assert.equal(generated.manifest.problems.length, 0, cabinet.pickLabel);
  }
});
