import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import core from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { isShopCopy, sourceSha256, tablesSha256 } from "../supabase/functions/_shared/preset-core/fingerprint.mjs";
import { SHOP_PRESET_CORE_SHA256, SHOP_PRESET_TABLES_SHA256 } from "../supabase/functions/_shared/constants.mjs";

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
  assert.equal(isShopCopy, true);
  assert.equal(sourceSha256, SHOP_PRESET_CORE_SHA256);
  assert.equal(tablesSha256, SHOP_PRESET_TABLES_SHA256);
});

test("the core loads and exposes the preset calls", () => {
  for (const name of ["generate", "presetManifest", "apiParameters", "packPresets", "groupCabinets"]) {
    assert.equal(typeof core[name], "function", name);
  }
});

test("apiParameters sends every box, with a picked point on planTarget", () => {
  const namespace = core.presetNamespace({
    documentId: "ffb2d7d79c6f1acfbfdcffac",
    versionId: "111111111111111111111111",
    elementId: "222222222222222222222222",
    microversion: "333333333333333333333333",
  });
  const manifest = {
    featureType: "presetSteps",
    typeName: "Steps",
    params: [
      { id: "planTarget", type: "query", default: [] },
      { id: "planAngle", type: "angle", unit: "degree", default: 0 },
      { id: "planMirror", type: "boolean", default: false },
      { id: "planUse", type: "enum", enumName: "PlanUse", values: ["SAVED", "OWN"], default: "SAVED" },
    ],
  };
  const list = core.apiParameters(manifest, {
    namespace,
    values: { planTarget: [{ btType: "BTMIndividualQuery-138", deterministicIds: ["PICK"] }], planAngle: "90 deg" },
  });
  assert.deepEqual(core.apiParameters.problems, []);
  assert.equal(list.length, manifest.params.length);
  assert.deepEqual(list[0].queries[0].deterministicIds, ["PICK"]);
  assert.equal(list[1].expression, "90 deg");
  assert.equal(list[3].namespace, namespace);
  const body = core.apiFeatureBody(manifest, { namespace, name: "Steps", values: {} });
  assert.equal(body.feature.namespace, namespace);
  assert.equal(body.feature.parameters.length, manifest.params.length);
});
