import assert from "node:assert/strict";
import test from "node:test";
import core from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";
import { IDS, call, seedPack, shapeFeature, shopSession } from "./preset-harness.mjs";

async function storedPreset(db, { name, toolsVersionId, problem = false }) {
  const feature = shapeFeature({
    id: `F${name}`,
    cabinetName: name,
    parameters: problem ? [{ parameterId: "note", btType: "BTMParameterString-149", value: "PROBLEM This cabinet cannot be rebuilt." }] : [],
  });
  const show = featuresToShow([feature]);
  const grouped = core.groupCabinets(show);
  const included = core.includeFor(show, grouped, grouped.cabinets[0].id);
  const generated = core.generate({
    name: `Preset C${name}`,
    typeName: name,
    where: "other",
    features: included.features,
    show: included.text,
    toolImports: {
      [IDS.sourceTab]: { documentId: IDS.tools, versionId: toolsVersionId, microversion: IDS.mv, elementId: IDS.shapeTab },
    },
  });
  return db.presetUpsert({
    short_id: name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "preset01",
    name,
    category: "Kitchen",
    folder_path: [],
    feature_type: generated.fnName,
    version_id: "000000000000000000000010",
    element_microversion: IDS.mv,
    namespace: `d${IDS.presets}::v000000000000000000000010::e${IDS.packElement}::m${IDS.mv}`,
    manifest: generated.manifest,
    code: generated.code,
    source: [feature],
    source_ref: {},
    group_notes: [],
    tools_version_id: toolsVersionId,
    default_values: {},
    status: "ready",
  });
}

test("a new tools version rewrites packs without reading the source Part Studios", async () => {
  const session = await shopSession({
    versions: [{ id: IDS.toolsVersionNew, name: "Tools next", createdAt: "2026-12-08T12:00:00Z" }],
  });
  await seedPack(session.db, { count: 0, toolsVersionId: IDS.toolsVersionNew, elementId: "77777777777777777777777a" });
  await storedPreset(session.db, { name: "Steps", toolsVersionId: IDS.toolsVersion });
  await storedPreset(session.db, { name: "Shelf", toolsVersionId: IDS.toolsVersion });
  const result = await call(session, "/preset/regenerate", { body: {} });
  assert.equal(result.status, 200, result.payload.error);
  assert.equal(result.calls.some((item) => item.path.includes("/partstudios/") && item.path.includes("/features?")), false);
  assert.equal(result.calls.filter((item) => item.method === "POST" && item.path.includes("/featurestudios/") && item.path.includes("/e/")).length, 1);
  assert.equal(result.calls.filter((item) => item.method === "POST" && item.path.endsWith("/versions")).length, 1);
  assert.equal(result.calls.filter((item) => item.method === "GET" && item.path.includes(`/d/${IDS.tools}/`) && item.path.endsWith("/elements")).length, 1);
  assert.equal(result.calls.filter((item) => item.method === "GET" && item.path.includes(`/d/${IDS.presets}/`) && item.path.endsWith("/elements")).length, 1);
  assert.equal(result.payload.calls, 5);
  for (const row of session.db.presets()) assert.equal(row.tools_version_id, IDS.toolsVersionNew);
  const second = await call(session, "/preset/regenerate", { body: {} });
  assert.equal(second.payload.calls, 0);
  assert.equal(second.payload.updated, false);
});

test("a preset that comes back with a PROBLEM keeps its old tools version", async () => {
  const session = await shopSession({
    versions: [{ id: IDS.toolsVersionNew, name: "Tools next", createdAt: "2026-12-08T12:00:00Z" }],
  });
  await seedPack(session.db, { count: 0, toolsVersionId: IDS.toolsVersionNew, elementId: "77777777777777777777777b" });
  await storedPreset(session.db, { name: "Good", toolsVersionId: IDS.toolsVersion });
  const stuck = await storedPreset(session.db, { name: "Stuck", toolsVersionId: IDS.toolsVersion, problem: true });
  const oldNamespace = stuck.namespace;
  const result = await call(session, "/preset/regenerate", { body: {} });
  assert.equal(result.status, 200, result.payload.error);
  const good = session.db.presets().find((row) => row.name === "Good");
  const held = session.db.presets().find((row) => row.name === "Stuck");
  assert.equal(good.tools_version_id, IDS.toolsVersionNew);
  assert.equal(held.tools_version_id, IDS.toolsVersion);
  assert.equal(held.namespace, oldNamespace);
  assert.match(result.payload.warnings.join(" "), /PROBLEM/);
});

test("regenerate dry run makes no Onshape calls", async () => {
  const session = await shopSession();
  await storedPreset(session.db, { name: "Steps", toolsVersionId: IDS.toolsVersion });
  const result = await call(session, "/preset/regenerate", { body: { dryRun: true } });
  assert.equal(result.payload.calls, 0);
  assert.equal(result.payload.dryRun, true);
});
