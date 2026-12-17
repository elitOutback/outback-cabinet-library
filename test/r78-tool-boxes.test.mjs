import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import core, { presetTables } from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";
import {
  boxesFromSpecs,
  boxesFromTables,
  fillMissingBoxes,
  tablesWithBoxes,
} from "../supabase/functions/_shared/tool-boxes.mjs";
import { IDS, call, seedPack, shopSession } from "./preset-harness.mjs";

// the real Storage Console row's saved Part Studio features (Supabase presets.source, Dec 17 2026)
const storageSource = JSON.parse(readFileSync(new URL("./fixtures/presets/r78_storage_console_source.json", import.meta.url), "utf8"));
const CURRENT_TOOLS = "0f04228d84f2745b42a28bce";

function toolMap(versionId) {
  const map = {};
  for (const id of Object.values(presetTables.studios)) map[id] = { documentId: IDS.tools, versionId, microversion: IDS.mv, elementId: id };
  return map;
}

function generateStorage(boxes) {
  const parsed = core.parseShowCode(featuresToShow(storageSource));
  const grouped = core.groupCabinets(parsed);
  const rows = parsed.features.filter((feature) => feature.callee).map((feature) => ({ f: feature, rows: core.buildRows(feature, presetTables), include: false }));
  core.includeFor(rows, grouped, grouped.cabinets[0].id);
  const result = core.generate({
    name: "Preset C8cd5d0e6",
    typeName: "Storage Console",
    imports: parsed.imports,
    version: parsed.version,
    features: rows,
    tables: boxes ? tablesWithBoxes(boxes) : presetTables,
    where: "other",
    toolImports: toolMap(CURRENT_TOOLS),
  });
  if (!boxes) return result;
  const filled = fillMissingBoxes(result.code, boxes);
  return { ...result, code: filled.code, filled: filled.filled };
}

function cornerJoints(code) {
  const at = code.indexOf('"cornerJoints" :');
  return code.slice(at, code.indexOf("\n", at));
}

function shapeCall(code) {
  const at = code.indexOf("cabinetShape(context, id + ");
  return code.slice(at, code.indexOf("});", at));
}

test("tables were rebuilt from the Dec 15 tools: Switch face, shelf cleats, skip cleat edges, obstacle offsets", () => {
  assert.deepEqual(presetTables.itemDefaults.cabinetShape.cornerJoints.cjSwitchFace, { t: "bool", v: false });
  for (const key of ["shelfCleats", "shelfCleatsAbove", "shelfCleatSkip"]) assert.ok(presetTables.itemDefaults.cabinetInterior.items[key], key);
  for (const key of ["eoAmount", "eoPicks"]) assert.ok(presetTables.itemDefaults.cabinetObstacle.edgeOffsets[key], key);
  assert.deepEqual(presetTables.boxes.cabinetShape.skipCleatEdges, { t: "query" });
  assert.deepEqual(presetTables.boxesToolsVersions, [CURRENT_TOOLS]);
});

test("Storage Console: both Angle butt corner rows now carry Switch face, and Skip cleat edges is sent", () => {
  const made = generateStorage(boxesFromTables());
  const corners = cornerJoints(made.code);
  assert.equal((corners.match(/"cjJoint" : CabMiterJoint\.ANGLE_BUTT/g) || []).length, 2);
  assert.equal((corners.match(/"cjSwitchFace" : false/g) || []).length, 2);
  assert.match(shapeCall(made.code), /"skipCleatEdges" : qNothing\(\)/);
  assert.ok(made.filled.includes("cabinetShape.skipCleatEdges"));
  assert.equal(made.notes.filter((note) => /^PROBLEM/.test(note)).length, 0);
});

test("every box Cabinet Shape declares is in the Storage Console call", () => {
  const call = shapeCall(generateStorage(boxesFromTables()).code);
  const missing = Object.keys(presetTables.boxes.cabinetShape).filter((key) => !call.includes('"' + key + '" :'));
  assert.deepEqual(missing, []);
});

test("fillMissingBoxes adds only what is missing and leaves set values alone", () => {
  const code = 'cabinetShape(context, id + "Fa", {\n            "omitBottom" : true,\n            "plan" : q });\n        extrude(context, id + "Fb", { "depth" : 1 * inch });';
  const boxes = { cabinetShape: { top: { omitBottom: { t: "bool", v: false }, skipCleatEdges: { t: "query" }, cleatScribe: { t: "len", v: 0 } } } };
  const out = fillMissingBoxes(code, boxes);
  assert.deepEqual(out.filled, ["cabinetShape.skipCleatEdges", "cabinetShape.cleatScribe"]);
  assert.match(out.code, /"plan" : q, "skipCleatEdges" : qNothing\(\), "cleatScribe" : 0 \* inch \}\);/);
  assert.match(out.code, /"omitBottom" : true/);
  assert.match(out.code, /extrude\(context, id \+ "Fb", \{ "depth" : 1 \* inch \}\);/);
});

test("featurespecs are read into the same box list shape", () => {
  const boxes = boxesFromSpecs({
    featureSpecs: [{
      featureType: "cabinetShape",
      parameters: [
        { btType: "BTParameterSpecQuery-150", parameterId: "skipCleatEdges" },
        { btType: "BTParameterSpecQuantity-173", parameterId: "cleatScribe", defaultValue: { value: 0.0254, units: "meter" } },
        { btType: "BTParameterSpecArray-2600", parameterId: "cornerJoints", parameters: [
          { btType: "BTParameterSpecBoolean-170", parameterId: "cjSwitchFace", defaultValue: { value: false } },
          { btType: "BTParameterSpecEnum-171", parameterId: "cjJoint", enumName: "CabMiterJoint", defaultValue: { value: "RUN_PAST" } },
        ] },
      ],
    }],
  });
  assert.deepEqual(boxes.cabinetShape.top.skipCleatEdges, { t: "query" });
  assert.deepEqual(boxes.cabinetShape.top.cleatScribe, { t: "len", v: 1 });
  assert.deepEqual(boxes.cabinetShape.items.cornerJoints.cjSwitchFace, { t: "bool", v: false });
  assert.equal(tablesWithBoxes(boxes).itemDefaults.cabinetShape.cornerJoints.cjJoint.v, "RUN_PAST");
});

async function storageRow(db, { toolsVersionId, namespace = "dffb2d7d79c6f1acfbfdcffac::va47fbc13d62269bc3ff4f85f::e777777777777777777777777::mdfa7df33b9a14980e9654ffd", packId = null }) {
  const made = generateStorage(null);
  return db.presetUpsert({
    id: "058f25d0-1fea-48ca-b687-93ff5e544a6c",
    short_id: "8cd5d0e6",
    name: "Storage Console",
    category: "Cabinets",
    folder_path: ["Trailer", "Bunk"],
    feature_type: made.fnName,
    pack_id: packId,
    version_id: "a47fbc13d62269bc3ff4f85f",
    element_microversion: "dfa7df33b9a14980e9654ffd",
    namespace,
    manifest: made.manifest,
    code: made.code,
    source: storageSource,
    source_ref: { cabinetId: "FRb8xUm5dhcbgPB_1" },
    group_notes: [],
    tools_version_id: toolsVersionId,
    default_values: {},
    status: "ready",
  });
}

test("check says when the tools are newer and writes nothing", async () => {
  const session = await shopSession({ versions: [{ id: IDS.toolsVersionNew, name: "Tools next", createdAt: "2026-12-15T12:00:00Z" }] });
  await storageRow(session.db, { toolsVersionId: IDS.toolsVersion });
  const result = await call(session, "/preset/regenerate", { body: { check: true } });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.payload.newer, true);
  assert.equal(result.payload.count, 1);
  assert.equal(result.calls.filter((item) => item.method === "POST").length, 0);
  assert.equal(session.db.presets()[0].tools_version_id, IDS.toolsVersion);
});

test("force rebuilds a preset already on the current tools, in its own pack, once, and keeps the old one to go back to", async () => {
  const session = await shopSession();
  const pack = await seedPack(session.db, { count: 1, toolsVersionId: IDS.toolsVersion });
  const oldNamespace = "dffb2d7d79c6f1acfbfdcffac::va47fbc13d62269bc3ff4f85f::e777777777777777777777777::mdfa7df33b9a14980e9654ffd";
  await storageRow(session.db, { toolsVersionId: IDS.toolsVersion, packId: pack.id, namespace: oldNamespace });
  const plain = await call(session, "/preset/regenerate", { body: {} });
  assert.equal(plain.payload.updated, false);
  const result = await call(session, "/preset/regenerate", { body: { force: true } });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.payload.updated, true);
  assert.ok(result.payload.calls <= 6, "calls " + result.payload.calls);
  const written = session.state.lastWrite.contents;
  assert.equal((written.match(/export const presetC8cd5d0e6 = defineFeature/g) || []).length, 1);
  assert.equal((cornerJoints(written).match(/"cjSwitchFace" : false/g) || []).length, 2);
  const row = session.db.presets()[0];
  assert.notEqual(row.namespace, oldNamespace);
  assert.equal(row.source_ref.previous.namespace, oldNamespace);
  assert.equal(row.source_ref.cabinetId, "FRb8xUm5dhcbgPB_1");

  const library = await call(session, "/library", { method: "GET" });
  const card = library.payload.categories.flatMap((category) => category.cabinets)[0];
  assert.equal(card.hasFallback, true);

  const back = await call(session, "/preset/revert", { body: { presetId: row.id } });
  assert.equal(back.status, 200, back.payload.error);
  assert.equal(back.payload.calls, 0);
  const reverted = session.db.presets()[0];
  assert.equal(reverted.namespace, oldNamespace);
  assert.equal(reverted.source_ref.previous.namespace, row.namespace);
});

test("an insert that is not red is kept as the version to go back to", async () => {
  const session = await shopSession({ insertStatus: "INFO" });
  const row = await storageRow(session.db, { toolsVersionId: IDS.toolsVersion });
  const result = await call(session, "/insert", {
    body: { presetId: row.id, target: { documentId: IDS.sourceDoc, workspaceId: IDS.sourceWs, elementId: IDS.sourceEl } },
  });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(session.db.presets()[0].source_ref.lastGood.namespace, row.namespace);
});

test("a tools version the tables were not built from reads featurespecs once per tab, then uses the cache", async () => {
  const session = await shopSession({
    coldBoxes: true,
    versions: [{ id: IDS.toolsVersionNew, name: "Tools next", createdAt: "2026-12-15T12:00:00Z" }],
    featureSpecs: { featureSpecs: [{ featureType: "cabinetShape", parameters: [{ btType: "BTParameterSpecQuery-150", parameterId: "brandNewPick" }] }] },
  });
  await seedPack(session.db, { count: 0, toolsVersionId: IDS.toolsVersionNew, elementId: "77777777777777777777777a" });
  await storageRow(session.db, { toolsVersionId: IDS.toolsVersion });
  const result = await call(session, "/preset/regenerate", { body: {} });
  assert.equal(result.status, 200, result.payload.error);
  const reads = session.state.specReads;
  assert.ok(reads >= 1 && reads <= 3, "featurespecs reads " + reads);
  assert.match(shapeCall(session.state.lastWrite.contents), /"brandNewPick" : qNothing\(\)/);
  await call(session, "/preset/regenerate", { body: { force: true } });
  assert.equal(session.state.specReads, reads);
});
