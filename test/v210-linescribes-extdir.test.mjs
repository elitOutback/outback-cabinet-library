import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function loadFrontendCore() {
  const ctx = {
    window: {},
    console,
    Math,
    JSON,
    RegExp,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Error,
    Date,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(root, "frontend/js/preset-maker-tables.js"), "utf8"), ctx);
  vm.runInNewContext(fs.readFileSync(path.join(root, "frontend/js/preset-maker-core.js"), "utf8"), ctx);
  return { Core: ctx.PresetCore || ctx.window.PresetCore, tables: ctx.window.TABLES };
}

test("v2.10 tables include CabExtendDir enum, extendParts exDir/exFlip, and lineScribes itemDefaults", () => {
  const { tables } = loadFrontendCore();
  assert.ok(Array.isArray(tables.enums.CabExtendDir));
  assert.equal(
    JSON.stringify(tables.enums.CabExtendDir.map((e) => e.id)),
    JSON.stringify(["AUTO", "SIDEWAYS", "UP", "DOWN"])
  );
  assert.equal(
    JSON.stringify(tables.itemDefaults.cabinetShape.extendParts.exDir),
    JSON.stringify({ t: "enum", v: "AUTO", e: "CabExtendDir" })
  );
  assert.equal(
    JSON.stringify(tables.itemDefaults.cabinetShape.extendParts.exFlip),
    JSON.stringify({ t: "bool", v: false })
  );
  assert.equal(
    JSON.stringify(tables.itemDefaults.cabinetShape.lineScribes),
    JSON.stringify({ edges: { t: "query" }, amount: { t: "len", v: 0 } })
  );
});

test("v2.10 generate exposes adjustable lineScribes array (Medicine Cabinet pre-filled + Drop Wall Closet exDir/exFlip)", () => {
  const { Core, tables } = loadFrontendCore();
  const showPath = "/workspace/bub69b/pm/show_thick_newver.txt";
  if (!fs.existsSync(showPath)) return;
  const show = fs.readFileSync(showPath, "utf8");
  const parsed = Core.parseShowCode(show);
  const grouped = Core.groupCabinets(parsed);

  function gen(name) {
    const cab = grouped.cabinets.find((c) => c.name === name);
    assert.ok(cab, "found " + name);
    const rows = parsed.features.map((f) => ({ f, rows: Core.buildRows(f), include: true }));
    Core.includeFor(rows, grouped, cab.id);
    const out = Core.generate({
      name,
      typeName: name,
      imports: parsed.imports,
      version: parsed.version,
      features: rows,
      tables,
    });
    return { out, man: Core.presetManifest(out.code) };
  }

  // Drop Wall Closet: lineScribes array + extendParts exDir/exFlip
  const dwc = gen("Drop Wall Closet");
  assert.equal(dwc.man.problems.length, 0, JSON.stringify(dwc.man.problems));
  const dwcLs = dwc.man.params.find((p) => /_lineScribes$/.test(p.id));
  assert.ok(dwcLs && dwcLs.type === "array");
  assert.ok(dwcLs.items.some((it) => it.id === "lsEdges" && it.type === "query"));
  assert.ok(dwcLs.items.some((it) => it.id === "lsAmount" && it.type === "length"));
  assert.ok(dwc.man.params.some((p) => p.id === "p2_ext0_dir" && p.type === "enum"));
  assert.ok(dwc.man.params.some((p) => p.id === "p2_ext0_flip" && p.type === "boolean"));
  assert.match(dwc.out.code, /"exDir"\s*:\s*exDir,\s*"exFlip"\s*:\s*exFlip/);

  // Medicine Cabinet: has a saved 0.5 in line scribe -> pre-filled in defaults map
  const med = gen("Medicine Cabinet");
  assert.equal(med.man.problems.length, 0, JSON.stringify(med.man.problems));
  const medLs = med.man.params.find((p) => /_lineScribes$/.test(p.id));
  assert.ok(medLs && medLs.type === "array");
  assert.ok(medLs.items.some((it) => it.id === "lsAmount" && it.default === 0.5));
  assert.match(med.out.code, /"p2_lineScribes"\s*:\s*\[\{\s*"lsEdges"\s*:\s*qNothing\(\),\s*"lsAmount"\s*:\s*0\.5\s*\*\s*inch\s*\}\]/);
});

test("v2.10 updatePreset upgrades v2.9 Medicine Cabinet with pre-filled adjustable lineScribes", () => {
  const { Core, tables } = loadFrontendCore();
  const oldMedPath = "/workspace/bub69b/pm/gen_thick_newver/cps_Medicine_Cabinet.fs";
  if (!fs.existsSync(oldMedPath)) return;
  const oldCode = fs.readFileSync(oldMedPath, "utf8");
  const U = Core.parsePresetCode(oldCode, tables);
  const upd = Core.updatePreset(U, { tables });
  const man = Core.presetManifest(upd.code);
  assert.equal(man.problems.length, 0, JSON.stringify(man.problems));
  const lsParam = man.params.find((p) => p.id === "p2_lineScribes");
  assert.ok(lsParam && lsParam.type === "array");
  assert.ok(lsParam.items.some((it) => it.id === "lsEdges" && it.type === "query"));
  assert.ok(lsParam.items.some((it) => it.id === "lsAmount" && it.type === "length" && it.default === 0.5));
  assert.match(upd.code, /"p2_lineScribes"\s*:\s*\[\{\s*"lsEdges"\s*:\s*qNothing\(\),\s*"lsAmount"\s*:\s*0\.5\s*\*\s*inch\s*\}\]/);
  assert.match(upd.code, /savedItems is array, userItems is array/);
  assert.match(upd.code, /, definition\.p2_lineScribes\)/);
});

test("v2.10 updatePreset upgrades v2.9 Drop Wall Closet _moveExtend to carry exDir/exFlip", () => {
  const { Core, tables } = loadFrontendCore();
  const oldDwcPath = "/workspace/bub69b/pm/gen_thick_newver/cps_Drop_Wall_Closet.fs";
  if (!fs.existsSync(oldDwcPath)) return;
  const oldCode = fs.readFileSync(oldDwcPath, "utf8");
  const U = Core.parsePresetCode(oldCode, tables);
  const upd = Core.updatePreset(U, { tables });
  const man = Core.presetManifest(upd.code);
  assert.equal(man.problems.length, 0, JSON.stringify(man.problems));
  assert.match(upd.code, /"exDir"\s*:\s*exDir,\s*"exFlip"\s*:\s*exFlip/);
});
