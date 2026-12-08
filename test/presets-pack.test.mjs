import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { IDS, call, seedPack, shopSession, sourceBody, warmTools } from "./preset-harness.mjs";

const featuresDoc = JSON.parse(readFileSync(new URL("./fixtures/presets/r55one_ps2_15cabinets_features.json", import.meta.url), "utf8"));
const groups = JSON.parse(readFileSync(new URL("./fixtures/presets/r55one_ps2_15cabinets_groups.json", import.meta.url), "utf8"));
const realFeatures = featuresDoc.features;
const cabinetIds = groups.cabinets.map((cabinet) => cabinet.id);

function studio(features) {
  return { features, featureStates: {}, sourceMicroversion: "999999999999999999999999" };
}

const olderCode = `FeatureScript 3132;
import(path : "onshape/std/common.fs", version : "3132.0");

annotation { "Feature Type Name" : "First" }
export const presetOlder001 = defineFeature(function(context is Context, id is Id, definition is map)
    precondition
    {
    }
    {
    });
// PRESET-MANIFEST v1 {"manifestVersion":1,"featureType":"presetOlder001","typeName":"First","params":[],"problems":[]}
`;

test("a pack rewrite keeps every preset and moves the others onto the new namespace", async () => {
  const session = await shopSession({ features: studio(realFeatures) });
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
    code: olderCode,
    source: [],
    source_ref: {},
    group_notes: [],
    tools_version_id: IDS.toolsVersion,
    default_values: {},
    status: "ready",
  });
  const result = await call(session, "/preset/save", { body: sourceBody([cabinetIds[1]], { names: { [cabinetIds[1]]: "Second" } }) });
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
  const session = await shopSession({ features: studio(realFeatures) });
  await warmTools(session.db);
  await seedPack(session.db, { count: 1, toolsVersionId: "000000000000000000000099" });
  const result = await call(session, "/preset/save", { body: sourceBody([cabinetIds[0]]) });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.calls.filter((item) => item.method === "POST" && item.path.includes("/featurestudios/") && !item.path.includes("/e/")).length, 1);
  const packs = session.db.packs();
  assert.equal(packs.length, 2);
  assert.equal(packs.filter((pack) => pack.tools_version_id === IDS.toolsVersion).length, 1);
});

test("six presets spill into a second pack and neither pack holds more than five", async () => {
  const session = await shopSession({ features: studio(realFeatures) });
  await warmTools(session.db);
  const result = await call(session, "/preset/save", { body: sourceBody(cabinetIds.slice(0, 6)) });
  assert.equal(result.status, 200, result.payload.error);
  const packs = session.db.packs();
  assert.equal(packs.length, 2);
  const counts = packs.map((pack) => session.db.presets().filter((row) => row.pack_id === pack.id).length).sort((a, b) => b - a);
  assert.deepEqual(counts, [5, 1]);
  assert.equal(result.calls.filter((item) => item.method === "POST" && item.path.includes("/versions")).length, 1);
  assert.equal(result.calls.filter((item) => item.method === "POST" && item.path.includes("/featurestudios/") && item.path.includes("/e/")).length, 2);
});
