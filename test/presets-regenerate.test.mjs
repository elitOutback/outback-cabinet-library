import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import core, { presetTables } from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";
import { IDS, call, seedPack, shapeFeature, shopSession } from "./preset-harness.mjs";

const realFeatures = JSON.parse(readFileSync(new URL("./fixtures/presets/r55one_ps2_15cabinets_features.json", import.meta.url), "utf8")).features;
const groups = JSON.parse(readFileSync(new URL("./fixtures/presets/r55one_ps2_15cabinets_groups.json", import.meta.url), "utf8"));

function toolMap(versionId) {
  const map = {};
  for (const id of Object.values(presetTables.studios)) {
    map[id] = { documentId: IDS.tools, versionId, microversion: IDS.mv, elementId: id };
  }
  return map;
}

async function storedPreset(db, { name, toolsVersionId, problem = false, cabinetIndex = 0 }) {
  const cabinet = groups.cabinets[cabinetIndex];
  const source = problem
    ? [shapeFeature({ id: "Fshape_0", cabinetName: name })]
    : realFeatures.filter((feature) => cabinet.ids.includes(feature.featureId) || feature.featureType === "cabinetJobSettings");
  const parsed = core.parseShowCode(featuresToShow(source));
  const grouped = core.groupCabinets(parsed);
  const rows = parsed.features.filter((feature) => feature.callee).map((feature) => ({
    f: feature,
    rows: core.buildRows(feature, presetTables),
    include: false,
  }));
  const root = grouped.cabinets[0];
  if (root) core.includeFor(rows, grouped, root.id);
  const generated = core.generate({
    name: `Preset C${name.replace(/\W/g, "")}`,
    typeName: name,
    imports: parsed.imports,
    version: parsed.version,
    features: rows,
    tables: presetTables,
    where: "other",
    toolImports: toolMap(toolsVersionId),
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
    source,
    source_ref: root ? { cabinetId: root.id } : {},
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
  await storedPreset(session.db, { name: "Shelf", toolsVersionId: IDS.toolsVersion, cabinetIndex: 1 });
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
