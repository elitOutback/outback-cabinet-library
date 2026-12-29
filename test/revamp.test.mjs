import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import core from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import tables from "../supabase/functions/_shared/preset-core/preset_tables.json" with { type: "json" };
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";
import { handleSave } from "../supabase/functions/_shared/presets.mjs";

const cabPs = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/revamp_cabinet_ps_features.json.gz", import.meta.url))).toString("utf8"));
const show = featuresToShow(cabPs.features, { featureStates: cabPs.featureStates });
const parsed = core.parseShowCode(show);
const grouped = core.groupCabinets(parsed);

function genCab(name, mutate) {
  const cab = grouped.cabinets.find((c) => c.name === name);
  assert.ok(cab, "found cabinet " + name);
  const rows = parsed.features.map((f) => ({ f, rows: core.buildRows(f), include: true }));
  core.includeFor(rows, grouped, cab.id);
  if (mutate) mutate(rows, cab);
  const out = core.generate({ name, typeName: name, imports: parsed.imports, version: parsed.version, features: rows, tables });
  return { out, man: core.presetManifest(out.code), rows };
}

test("preset_tables includes Door & Drawer flatOnBack and flatOverhang defaults", () => {
  const raw = JSON.stringify(tables);
  assert.match(raw, /"flatOnBack":\{"t":"bool","v":false\}/);
  assert.match(raw, /"flatOverhang"/);
});

test("all 4 real cabinets expose real per-type Query edge picks and zero planEdge/profEdge dropdowns", () => {
  for (const name of ["Storage Console", "Drop Wall Closet", "Steps - 3", "Step Wall"]) {
    const { out, man } = genCab(name);
    assert.ok(man.params.some((p) => p.id === "planUse"), name + " has planUse");
    assert.ok(man.params.some((p) => p.id === "planTarget"), name + " has planTarget");
    assert.ok(man.params.some((p) => p.id === "planEdges"), name + " has planEdges");
    for (const k of ["planPick_faces", "planPick_ends", "planPick_finishedEnds", "planPick_backs", "planPick_finishedBacks", "planPick_appliedPanels", "planPick_noneEdges"]) {
      assert.ok(man.params.some((p) => p.id === k && p.type === "query"), name + " has " + k);
    }
    assert.equal(out.code.includes("planEdge0"), false, name + " has no planEdge0 dropdown");
    assert.equal(out.code.includes("profEdge0"), false, name + " has no profEdge0 dropdown");
  }
});

test("Drop Wall Closet exposes extendParts picks with valid LengthBoundSpec and FN_moveExtend", () => {
  const { out, man } = genCab("Drop Wall Closet");
  assert.ok(man.params.some((p) => p.id === "p2_ext0_edge" && p.type === "query"));
  assert.ok(man.params.some((p) => p.id === "p2_ext0_upTo" && p.type === "query"));
  const amt = man.params.find((p) => p.id === "p2_ext0_amount" && p.type === "length");
  assert.ok(amt && amt.default === 0);
  assert.match(out.code, /_moveExtend\(/);
  assert.equal(/LengthBoundSpec/.test(out.code) && /undefined[^\]]*\]\s*\}\s*as\s*LengthBoundSpec/.test(out.code), false);
});

test("Steps - 3 and Step Wall expose adjustable side-profile dims, lock depth, use qSketchRegion, and remap extraScribeEdges", () => {
  const s3 = genCab("Steps - 3");
  const s3Dims = Object.fromEntries(s3.man.params.filter((p) => p.id.startsWith("profDim_")).map((p) => [p.id, p.default]));
  assert.equal(s3Dims.profDim_height, 33);
  assert.equal(s3Dims.profDim_height3, 23.5);
  assert.equal(s3Dims.profDim_height2, 9.5);
  assert.equal(s3Dims.profDim_height1, 4);
  assert.equal(s3Dims.profDim_run1, 4);
  assert.match(s3.out.code, /"pRegion"\s*:\s*qSketchRegion\(/);

  const sw = genCab("Step Wall");
  const swDims = Object.fromEntries(sw.man.params.filter((p) => p.id.startsWith("profDim_")).map((p) => [p.id, p.default]));
  assert.equal(swDims.profDim_height, 40);
  assert.equal(swDims.profDim_height2, 15);
  assert.equal(swDims.profDim_height1, 4);
  assert.equal(swDims.profDim_run1, 4);
  assert.match(sw.out.code, /0 \* inch - presetSizes\["depth"\]/);
  assert.match(sw.out.code, /"extraScribeEdges"\s*:\s*p3_extraScribeEdgesQ/);
});

test("suppressed features default OFF with checkbox and dynamic suppression adds SuppMode AUTO/ON/OFF", () => {
  let modShow = show;
  const dwc = grouped.cabinets.find((c) => c.name === "Drop Wall Closet");
  const f1 = dwc.fids[dwc.fids.length - 1];
  const f2 = dwc.fids[dwc.fids.length - 2];
  modShow = modShow.replace(new RegExp("(features\\." + f1 + "\\s*=\\s*function\\(id\\)[\\s\\S]*?if\\s*)\\(true\\)"), "$1(false)");
  modShow = modShow.replace(new RegExp("(features\\." + f2 + "\\s*=\\s*function\\(id\\)[\\s\\S]*?)(if\\s*\\(true\\))"), '$1// DYNAMIC-SUPPRESSION: "#Height > 30 in"\n$2');
  const p2 = core.parseShowCode(modShow);
  const g2 = core.groupCabinets(p2);
  const c2 = g2.cabinets.find((c) => c.name === "Drop Wall Closet");
  const rows = p2.features.map((f) => ({ f, rows: core.buildRows(f), include: true }));
  core.includeFor(rows, g2, c2.id);
  const out = core.generate({ name: "Drop Wall Closet", typeName: "Drop Wall Closet", imports: p2.imports, version: p2.version, features: rows, tables });
  const man = core.presetManifest(out.code);
  const en = man.params.find((p) => p.id.endsWith("_enabled") && p.type === "boolean");
  const sm = man.params.find((p) => p.id.endsWith("_suppMode") && p.type === "enum");
  assert.ok(en && en.default === false, "suppressed feature defaults OFF");
  assert.ok(sm && sm.default === "AUTO", "dynamic suppression defaults AUTO");
  assert.deepEqual(sm.values, ["AUTO", "ON", "OFF"]);
});

test("frontend has no bot names and no Preset - default prefix", () => {
  const html = readFileSync(new URL("../frontend/index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../frontend/styles.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../frontend/js/app.js", import.meta.url), "utf8");
  for (const [label, txt] of [["frontend/index.html", html], ["frontend/styles.css", css], ["frontend/js/app.js", app]]) {
    assert.equal(/\bBRIDGET\b|\bBubba\b/i.test(txt), false, label + " contains no bot names");
  }
  assert.equal(html.includes('value="Preset - New"'), false);
  assert.match(css, /--blue:\s*#0b62c4/);
  assert.match(html, /<link\s+rel="stylesheet"\s+href="\.\/styles\.css"\s*\/?>/);
});

test("presets.mjs auto-recovers when a preset_packs tab returns 404 Not found", async () => {
  const calls = [];
  let created = false;
  let packRow = {
    id: 7,
    document_id: "ffb2d7d79c6f1acfbfdcffac",
    workspace_id: "aaaaaaaaaaaaaaaaaaaaaaaa",
    element_id: "edec09e1fd9151f698741395",
    tools_document_id: "52b729297d7bedfdf422e4c7",
    tools_version_id: "0f04228d84f2745b42a28bce",
    std_version: 3132,
    preset_count: 1,
    current_microversion: null,
  };
  const ctx = {
    approved: () => true,
    session: { name: "Eli", email: "eli@outback.local" },
    now: () => new Date("2026-12-17T16:00:00Z"),
    deps: { apiCalls: calls },
    presetsDocumentId: () => "ffb2d7d79c6f1acfbfdcffac",
    packSize: () => 25,
    workspaceId: async () => "aaaaaaaaaaaaaaaaaaaaaaaa",
    toolsDocumentId: () => "52b729297d7bedfdf422e4c7",
    documentVersions: async () => [{ id: "0f04228d84f2745b42a28bce", name: "v1" }],
    versionElements: async () => [
      { id: "fe69c4a464aa738d9c37f58f", name: "01", elementType: "FEATURESTUDIO", microversionId: "6667b19737f653bf6d043d0b" },
      { id: "c69226653dc3174e811b39ca", name: "02", elementType: "FEATURESTUDIO", microversionId: "1134d2ac4c35fe294014ef4c" },
      { id: "111111111111111111111111", name: "Presets pack 02", elementType: "FEATURESTUDIO", microversionId: "222222222222222222222222" },
    ],
    db: {
      packForTools: async () => packRow,
      packCount: async () => 1,
      presetsInPack: async () => [],
      packUpdate: async (row) => { packRow = { ...packRow, ...row }; return packRow; },
      presetSave: async (row) => ({ id: "p1", ...row }),
      eventAdd: async () => {},
      cacheGet: async () => null,
      cachePut: async () => {},
      cacheSet: async () => {},
      presetInsert: async (row) => ({ id: 'p1', ...row }),
      presetUpsert: async (row) => ({ id: 'p1', ...row }),
      presetUpdate: async (row) => row,
    },
    onshapeJson: async (path, opts) => {
      calls.push({ path, method: opts?.method || "GET" });
      if (path.includes("/features") && (!opts?.method || opts.method === "GET")) return cabPs;
      if (path.includes("/versions") && (!opts?.method || opts.method === "GET")) {
        return [{ id: "0f04228d84f2745b42a28bce", name: "v1" }];
      }
      if (path.includes("/elements")) {
        return [
          { id: "fe69c4a464aa738d9c37f58f", name: "01", elementType: "FEATURESTUDIO", microversionId: "6667b19737f653bf6d043d0b" },
          { id: "c69226653dc3174e811b39ca", name: "02", elementType: "FEATURESTUDIO", microversionId: "1134d2ac4c35fe294014ef4c" },
          { id: "111111111111111111111111", name: "Presets pack 02", elementType: "FEATURESTUDIO", microversionId: "222222222222222222222222" },
        ];
      }
      if (path.includes("/featurestudios/") && path.includes("/e/edec09e1fd9151f698741395")) {
        const err = new Error("Onshape 404 Not found");
        err.status = 404;
        throw err;
      }
      if (path.endsWith("/featurestudios/d/ffb2d7d79c6f1acfbfdcffac/w/aaaaaaaaaaaaaaaaaaaaaaaa") && opts?.method === "POST") {
        created = true;
        return { id: "111111111111111111111111" };
      }
      if (path.includes("/featurestudios/") && path.includes("/e/111111111111111111111111")) {
        return { sourceMicroversion: "222222222222222222222222" };
      }
      if (path.includes("/versions") && opts?.method === "POST") {
        return { id: "333333333333333333333333" };
      }
      return {};
    },
  };
  const disc = await handleSave(ctx, {
    source: { documentId: "46dbaab4478a0c3544c7b3f2", workspaceId: "b333a058d55aad0c236b86a1", elementId: "37c538a23e56528e45e4ea86" },
    cabinetIds: [],
  });
  assert.ok(disc.cabinets.length === 4);
  assert.ok(Array.isArray(disc.cabinets[0].inputs) && disc.cabinets[0].inputs.length > 0, "discovery returns adjustable inputs");

  const saved = await handleSave(ctx, {
    source: { documentId: "46dbaab4478a0c3544c7b3f2", workspaceId: "b333a058d55aad0c236b86a1", elementId: "37c538a23e56528e45e4ea86" },
    cabinetIds: ["FdQGApGPBnunywD_19"],
    names: { FdQGApGPBnunywD_19: "Steps - 3" },
  });
  assert.equal(created, true, "recreated deleted pack tab after 404");
  assert.equal(packRow.element_id, "111111111111111111111111");
  assert.equal(saved.ok, true);
});
