import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import core, { presetTables } from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { IDS, call, shopSession } from "./preset-harness.mjs";

function rowsOf(parsed) {
  return parsed.features.filter((feature) => feature.callee).map((feature) => ({
    f: feature,
    rows: core.buildRows(feature, presetTables),
    include: false,
  }));
}

function toolMap() {
  const map = {};
  for (const id of Object.values(presetTables.studios)) {
    map[id] = { documentId: IDS.tools, versionId: IDS.toolsVersion, microversion: IDS.mv, elementId: id };
  }
  return map;
}

async function stepsPreset(session) {
  const show = readFileSync(new URL("./fixtures/presets/r55one_group_merged_show.txt", import.meta.url), "utf8");
  const parsed = core.parseShowCode(show);
  const grouped = core.groupCabinets(parsed);
  const cabinet = grouped.cabinets.find((item) => item.pickLabel === "Cab 6 — Steps");
  const rows = rowsOf(parsed);
  core.includeFor(rows, grouped, cabinet.id);
  const generated = core.generate({
    name: "Preset Csteps",
    typeName: "Steps",
    imports: parsed.imports,
    version: parsed.version,
    features: rows,
    tables: presetTables,
    where: "auto",
    toolImports: toolMap(),
  });
  // 47 boxes before round 55vars + the two Variables of this Steps (Height, Panel ...) that now start as boxes at their saved values
  assert.equal(generated.manifest.params.length, 49);
  assert.equal(generated.notes.some((note) => /^PROBLEM/.test(note)), false);
  const namespace = core.presetNamespace({
    documentId: IDS.presets,
    versionId: IDS.versionId,
    elementId: IDS.packElement,
    microversion: IDS.packMv,
  });
  const row = await session.db.presetUpsert({
    short_id: "steps0001",
    name: "Steps",
    category: "Kitchen",
    folder_path: ["Trailer"],
    feature_type: generated.fnName,
    namespace,
    manifest: generated.manifest,
    code: generated.code,
    default_values: {},
    status: "ready",
    tools_version_id: IDS.toolsVersion,
    source: [],
    source_ref: {},
    group_notes: cabinet.notes,
  });
  return { row, generated, namespace };
}

function target() {
  return { documentId: IDS.sourceDoc, workspaceId: IDS.sourceWs, elementId: IDS.sourceEl };
}

test("a ready preset inserts in one features post and sends every box", async () => {
  const session = await shopSession();
  const { row, generated, namespace } = await stepsPreset(session);
  const result = await call(session, "/insert", {
    body: {
      presetId: row.id,
      target: target(),
      pointId: "PICK1",
      turn: true,
      mirror: true,
      ownSizes: true,
      cabinetNumber: 3,
    },
  });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.payload.calls, 1);
  assert.equal(result.calls.length, 1);
  assert.match(result.calls[0].path, /\/partstudios\/d\/[^/]+\/w\/[^/]+\/e\/[^/]+\/features$/);
  assert.equal(result.calls[0].method, "POST");
  const feature = session.state.lastInsert.feature;
  assert.equal(feature.namespace, namespace);
  assert.equal(feature.parameters.length, generated.manifest.params.length);
  const ids = new Set(feature.parameters.map((param) => param.parameterId));
  for (const param of generated.manifest.params) assert.equal(ids.has(param.id), true, param.id);
  const point = feature.parameters.find((param) => param.parameterId === "planTarget");
  assert.deepEqual(point.queries[0].deterministicIds, ["PICK1"]);
  assert.equal(point.queryString, undefined);
  const angle = feature.parameters.find((param) => param.parameterId === "planAngle");
  assert.equal(angle.expression, "90 deg");
  const mirror = feature.parameters.find((param) => param.parameterId === "planMirror");
  assert.equal(mirror.value, true);
  const prefix = feature.parameters.find((param) => param.parameterId === "sizePrefix");
  assert.equal(prefix.value, "cab3_");
  for (const param of feature.parameters) {
    if (param.btType === "BTMParameterEnum-145") assert.equal(param.namespace, namespace);
  }
  assert.match(result.payload.message, /cabinet is in/i);
  assert.equal(result.payload.status, "INFO");
});

test("insert status words follow OK, INFO, WARNING, and ERROR", async () => {
  for (const [featureStatus, snippet] of [
    ["OK", "cabinet is in"],
    ["INFO", "cabinet is in"],
    ["WARNING", "warning, press Why"],
    ["ERROR", "went in red"],
  ]) {
    const session = await shopSession({ insertStatus: featureStatus });
    const { row } = await stepsPreset(session);
    const result = await call(session, "/insert", { body: { presetId: row.id, target: target() } });
    assert.equal(result.payload.calls, 1);
    assert.match(result.payload.message, new RegExp(snippet, "i"));
    const point = session.state.lastInsert.feature.parameters.find((param) => param.parameterId === "planTarget");
    assert.deepEqual(point.queries, []);
  }
});

test("a bad value is refused before any Onshape call", async () => {
  const session = await shopSession();
  const { row } = await stepsPreset(session);
  const result = await call(session, "/insert", {
    body: { presetId: row.id, target: target(), values: { notABox: "nope" } },
  });
  assert.equal(result.status, 400);
  assert.equal(result.payload.calls, 0);
  assert.equal(result.calls.length, 0);
  assert.match(result.payload.error, /notABox/);
});

test("the same request id does not insert twice", async () => {
  const session = await shopSession();
  const { row } = await stepsPreset(session);
  const body = { presetId: row.id, target: target(), requestId: "once-1" };
  const first = await call(session, "/insert", { body });
  assert.equal(first.payload.calls, 1);
  const second = await call(session, "/insert", { body });
  assert.equal(second.payload.calls, 0);
  assert.equal(second.payload.deduped, true);
});

test("why is one featurescript eval", async () => {
  const session = await shopSession();
  const { row } = await stepsPreset(session);
  const result = await call(session, "/preset/why", {
    body: { presetId: row.id, featureId: "Finserted_1", target: target() },
  });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.payload.calls, 1);
  assert.match(result.calls[0].path, /\/featurescript/);
  assert.match(result.payload.message, /Job Settings/);
});
