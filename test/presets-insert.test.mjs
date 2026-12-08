import assert from "node:assert/strict";
import test from "node:test";
import core from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";
import { IDS, call, shapeFeature, shopSession, toolNamespace } from "./preset-harness.mjs";

async function readyPreset(session, { status = "ready" } = {}) {
  const feature = shapeFeature();
  const show = featuresToShow([feature]);
  const grouped = core.groupCabinets(show);
  const included = core.includeFor(show, grouped, grouped.cabinets[0].id);
  const generated = core.generate({
    name: "Preset Cabc12345",
    typeName: "Steps",
    where: "other",
    show: included.text,
    features: included.features,
    toolImports: {
      [IDS.sourceTab]: {
        documentId: IDS.tools,
        versionId: IDS.toolsVersion,
        microversion: IDS.mv,
        elementId: IDS.shapeTab,
      },
    },
  });
  const namespace = core.presetNamespace({
    documentId: IDS.presets,
    versionId: IDS.versionId,
    elementId: IDS.packElement,
    microversion: IDS.packMv,
  });
  const row = await session.db.presetUpsert({
    short_id: "abc12345",
    name: "Steps",
    category: "Kitchen",
    folder_path: ["Trailer"],
    feature_type: generated.fnName,
    namespace: status === "needs-version" ? null : namespace,
    manifest: generated.manifest,
    code: generated.code,
    default_values: {},
    status,
    tools_version_id: IDS.toolsVersion,
    source: [feature],
    source_ref: {},
    group_notes: [],
  });
  return { row, generated, namespace };
}

function target() {
  return { documentId: IDS.sourceDoc, workspaceId: IDS.sourceWs, elementId: IDS.sourceEl };
}

test("a ready preset inserts in one features post and sends every box", async () => {
  const session = await shopSession();
  const { row, generated, namespace } = await readyPreset(session);
  const result = await call(session, "/insert", {
    body: { presetId: row.id, target: target(), pointId: "PICK1", turn: true, mirror: true, ownSizes: true, cabinetNumber: 3 },
  });
  assert.equal(result.status, 200);
  assert.equal(result.payload.calls, 1);
  assert.equal(result.calls.length, 1);
  assert.match(result.calls[0].path, /\/partstudios\/d\/[^/]+\/w\/[^/]+\/e\/[^/]+\/features$/);
  assert.equal(result.calls[0].method, "POST");
  const feature = session.state.lastInsert.feature;
  assert.equal(feature.namespace, namespace);
  assert.equal(feature.parameters.length, generated.manifest.parameters.length);
  const ids = new Set(feature.parameters.map((param) => param.parameterId));
  for (const param of generated.manifest.parameters) assert.equal(ids.has(param.id), true, param.id);
  const targetBox = feature.parameters.find((param) => param.parameterId === "planTarget");
  assert.deepEqual(targetBox.queries[0].deterministicIds, ["PICK1"]);
  assert.equal(targetBox.queryString, undefined);
  const plane = feature.parameters.find((param) => param.parameterId === "planPlane");
  assert.deepEqual(plane.queries, []);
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
    const { row } = await readyPreset(session);
    const result = await call(session, "/insert", { body: { presetId: row.id, target: target() } });
    assert.equal(result.payload.calls, 1);
    assert.match(result.payload.message, new RegExp(snippet, "i"));
    const empty = result.payload && session.state.lastInsert.feature.parameters.find((param) => param.parameterId === "planTarget");
    assert.deepEqual(empty.queries, []);
  }
});

test("a bad value is refused before any Onshape call", async () => {
  const session = await shopSession();
  const { row } = await readyPreset(session);
  const result = await call(session, "/insert", {
    body: { presetId: row.id, target: target(), values: { planAngle: 90 } },
  });
  assert.equal(result.status, 400);
  assert.equal(result.payload.calls, 0);
  assert.equal(result.calls.length, 0);
  assert.match(result.payload.error, /planAngle/);
});

test("the same request id does not insert twice", async () => {
  const session = await shopSession();
  const { row } = await readyPreset(session);
  const body = { presetId: row.id, target: target(), requestId: "once-1" };
  const first = await call(session, "/insert", { body });
  assert.equal(first.payload.calls, 1);
  const second = await call(session, "/insert", { body });
  assert.equal(second.payload.calls, 0);
  assert.equal(second.payload.deduped, true);
  assert.equal(session.state.calls.filter((item) => item.path.endsWith("/features") && item.method === "POST").length, 1);
});

test("why is one featurescript eval", async () => {
  const session = await shopSession();
  const { row } = await readyPreset(session);
  const result = await call(session, "/preset/why", {
    body: { presetId: row.id, featureId: "Finserted_1", target: target() },
  });
  assert.equal(result.status, 200);
  assert.equal(result.payload.calls, 1);
  assert.match(result.calls[0].path, /\/featurescript/);
  assert.match(result.payload.message, /Job Settings/);
  assert.equal(toolNamespace().includes(IDS.sourceTab), true);
});
