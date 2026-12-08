import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import core from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { isShopCopy, sourceSha256, tablesSha256 } from "../supabase/functions/_shared/preset-core/fingerprint.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";

const vendored = readFileSync(new URL("../supabase/functions/_shared/preset-core/preset_core.mjs", import.meta.url), "utf8");
const tables = readFileSync(new URL("../supabase/functions/_shared/preset-core/preset_tables.json", import.meta.url));
const shaFile = readFileSync(new URL("../scripts/preset-core.sha256", import.meta.url), "utf8").trim();

function embeddedSource(text) {
  const start = text.indexOf("/* BEGIN SOURCE */\n");
  const end = text.indexOf("/* END SOURCE */");
  assert.ok(start >= 0 && end > start);
  return text.slice(start + "/* BEGIN SOURCE */\n".length, end);
}

test("the vendored core matches its header and the sha256 file", () => {
  const header = vendored.match(/source-sha256: ([0-9a-f]{64})/);
  const tablesHeader = vendored.match(/tables-sha256: ([0-9a-f]{64})/);
  assert.ok(header);
  const sourceHash = createHash("sha256").update(embeddedSource(vendored)).digest("hex");
  assert.equal(sourceHash, header[1]);
  assert.equal(header[1], shaFile);
  assert.equal(sourceSha256, header[1]);
  assert.equal(createHash("sha256").update(tables).digest("hex"), tablesHeader[1]);
  assert.equal(tablesSha256, tablesHeader[1]);
  assert.equal(typeof isShopCopy, "boolean");
});

test("the core loads and exposes the preset calls", () => {
  for (const name of ["generate", "presetManifest", "apiParameters", "packPresets", "groupCabinets"]) {
    assert.equal(typeof core[name], "function", name);
  }
});

test("apiParameters lists every box for a cabinet, including the placement boxes", () => {
  const show = featuresToShow([{
    featureId: "Fshape",
    name: "Odd",
    featureType: "cabinetShape",
    parameters: [
      { parameterId: "cabinetName", btType: "BTMParameterString-149", value: "Odd" },
      { parameterId: "width", btType: "BTMParameterQuantity-147", expression: "36 in" },
      { parameterId: "cabinetType", btType: "BTMParameterEnum-145", enumName: "Cabinet type", value: "BASE" },
    ],
  }]);
  const grouped = core.groupCabinets(show);
  const included = core.includeFor(show, grouped, "Fshape");
  const generated = core.generate({ name: "Preset Codd", typeName: "Odd", where: "other", features: included.features, show: included.text });
  const namespace = core.presetNamespace({
    documentId: "ffb2d7d79c6f1acfbfdcffac",
    versionId: "111111111111111111111111",
    elementId: "222222222222222222222222",
    microversion: "333333333333333333333333",
  });
  const built = core.apiParameters(generated.manifest, {
    namespace,
    values: { planTarget: { deterministicIds: ["PICK"] }, planAngle: "90 deg" },
  });
  assert.equal(built.problems.length, 0);
  assert.equal(built.parameters.length, generated.manifest.parameters.length);
  const byId = Object.fromEntries(built.parameters.map((param) => [param.parameterId, param]));
  assert.equal(byId.planTarget.btType, "BTMParameterQueryList-148");
  assert.deepEqual(byId.planTarget.queries[0].deterministicIds, ["PICK"]);
  assert.equal(byId.planAngle.btType, "BTMParameterQuantity-147");
  assert.equal(byId.planAngle.expression, "90 deg");
  assert.equal(byId.width.expression, "36 in");
  assert.equal(byId.cabinetType.btType, "BTMParameterEnum-145");
  assert.equal(byId.cabinetType.namespace, namespace);
  assert.equal(byId.cabinetName.btType, "BTMParameterString-149");
  const body = core.apiFeatureBody(generated.manifest, { namespace, name: "Odd", values: {} });
  assert.equal(body.feature.namespace, namespace);
  assert.equal(body.feature.parameters.length, generated.manifest.parameters.length);
});
