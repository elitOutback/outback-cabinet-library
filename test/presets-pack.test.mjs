import assert from "node:assert/strict";
import test from "node:test";
import { IDS, call, seedPack, shapeFeature, shopSession, sourceBody, warmTools } from "./preset-harness.mjs";

function studio(features) {
  return { features, featureStates: {}, sourceMicroversion: "999999999999999999999999" };
}

test("a pack rewrite keeps every preset and moves the others onto the new namespace", async () => {
  const session = await shopSession({ features: studio([shapeFeature({ id: "Fshape_1", cabinetName: "Second" })]) });
  await warmTools(session.db);
  const pack = await seedPack(session.db, { count: 1 });
  await session.db.presetUpsert({
    short_id: "older001",
    name: "First",
    category: "Kitchen",
    folder_path: [],
    feature_type: "presetOlder001",
    pack_id: pack.id,
    version_id: "000000000000000000000001",
    element_microversion: "000000000000000000000002",
    namespace: "dold",
    manifest: { parameters: [] },
    code: "export const presetOlder001 = defineFeature(function(){});\n// PRESET-MANIFEST v1 {\"featureType\":\"presetOlder001\",\"parameters\":[]}\n",
    source: [],
    source_ref: {},
    group_notes: [],
    tools_version_id: IDS.toolsVersion,
    default_values: {},
    status: "ready",
  });
  const result = await call(session, "/preset/save", { body: sourceBody(["Fshape_1"], { names: { Fshape_1: "Second" } }) });
  assert.equal(result.status, 200, result.payload.error);
  const write = session.state.lastWrite.contents;
  assert.match(write, /presetOlder001/);
  assert.match(write, /presetC/);
  const older = session.db.presets().find((row) => row.short_id === "older001");
  const newer = session.db.presets().find((row) => row.name === "Second");
  assert.equal(older.namespace, newer.namespace);
  assert.match(older.namespace, new RegExp(`^d${IDS.presets}::v[0-9a-f]{24}::e${IDS.packElement}::m${IDS.packMv}$`));
});

test("a different tools version starts a new pack", async () => {
  const session = await shopSession({ features: studio([shapeFeature()]) });
  await warmTools(session.db);
  await seedPack(session.db, { count: 1, toolsVersionId: "000000000000000000000099" });
  const result = await call(session, "/preset/save", { body: sourceBody(["Fshape_0"]) });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.calls.filter((item) => item.method === "POST" && item.path.includes("/featurestudios/") && !item.path.includes("/e/")).length, 1);
  const packs = session.db.packs();
  assert.equal(packs.length, 2);
  assert.equal(packs.filter((pack) => pack.tools_version_id === IDS.toolsVersion).length, 1);
});

test("six presets spill into a second pack and neither pack holds more than five", async () => {
  const features = [0, 1, 2, 3, 4, 5].map((index) => shapeFeature({ id: `Fshape_${index}`, cabinetName: `Cab ${index}` }));
  const session = await shopSession({ features: studio(features) });
  await warmTools(session.db);
  const result = await call(session, "/preset/save", { body: sourceBody(features.map((feature) => feature.featureId)) });
  assert.equal(result.status, 200, result.payload.error);
  const packs = session.db.packs();
  assert.equal(packs.length, 2);
  const counts = packs.map((pack) => session.db.presets().filter((row) => row.pack_id === pack.id).length).sort((a, b) => b - a);
  assert.deepEqual(counts, [5, 1]);
  assert.equal(result.calls.filter((item) => item.method === "POST" && item.path.includes("/versions")).length, 1);
  assert.equal(result.calls.filter((item) => item.method === "POST" && item.path.includes("/featurestudios/") && item.path.includes("/e/")).length, 2);
});
