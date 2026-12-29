import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

test("v2.11 panel version badge is v2.11 and has outsideTiesBox", () => {
  const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
  assert.ok(html.includes('panel-build" content="v2.11"'));
  assert.ok(html.includes(">v2.11<"));
  assert.ok(html.includes('id="outsideTiesBox"'));
});

test("v2.6 preserves sketch cPoint sub-feature, exposes filtered outside tie with custom name, and uses plain fallback", () => {
  const { Core, tables } = loadFrontendCore();
  const show = `
FeatureScript 3149;
import(path : "onshape/std/geometry.fs", version : "3149.0");
export const build = defineFeature(function(context is Context, id is Id, definition is map)
    {
        var features = {};
        features.Fderived0000001_1 = function(id) {
            importDerived(context, id + "Fderived0000001_1", {});
        };
        try(features.Fderived0000001_1(id));
        features.Fsketch19000001_2 = function(id) {
            {
                features.Fcpoint00000001 = function(id) {
                    var ext_query;
                    ext_query = qCompressed(1.0,"%B5$QueryM5Sa$entityTypeBa$EntityTypeS4$EDGESb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.6$Fderived0000001_1wireOpS9$queryTypeSd$SKETCH_ENTITYSe$sketchEntityIdS4$e001",id);
                    annotation { "Feature Name" : "Edge point" }
                    cPoint(context, id + "Fcpoint00000001", { "entities" : qUnion([ext_query]), "parameter" : { 'value' : try(0.5), 'expression' : "0.5" }.value });
                };
                try(features.Fcpoint00000001(id));
            }
            var pl_query;
            pl_query = qCreatedBy(makeId("Top"), EntityType.FACE);
            var cp_query;
            cp_query = qCompressed(1.0,"%B5$QueryM4Sa$entityTypeBa$EntityTypeS6$VERTEXSb$historyTypeS8$CREATIONSb$operationIdB2$IdA1Sf.7$Fcpoint00000001pointOpS9$queryTypeS5$DUMMY",id);
            annotation { "Feature Name" : "Sketch 19" }
            var sketch = newSketch(context, id + "Fsketch19000001_2", { "sketchPlane" : qUnion([pl_query]), "disableImprinting" : false });
            skLineSegment(sketch, "L1", { "start" : vector(0 * inch, 0 * inch), "end" : vector(10 * inch, 0 * inch) });
            skConstraint(sketch, "C1", { "constraintType" : ConstraintType.COINCIDENT, "externalFirst" : qUnion([cp_query]), "localSecond" : "L1.start" });
            skSolve(sketch);
        };
        try(features.Fsketch19000001_2(id));
    });
`;
  const P = Core.parseShowCode(show);
  const FX = P.features.map((f) => ({ f, include: f.fid === "Fsketch19000001_2", rows: Core.buildRows(f, tables) }));
  const ot = Core.outsideTies(FX, tables);
  assert.equal(ot.ties.length, 1);
  assert.equal(ot.ties[0].kind, "EDGE");
  assert.equal(ot.ties[0].filter, "EntityType.EDGE");
  assert.equal(ot.ties[0].detail, "midpoint used");
  assert.ok(!ot.ties[0].defaultLabel.includes("Sketch 19"));

  const custom = Core.generate({
    name: "Kitchen Base",
    typeName: "Kitchen Base",
    imports: P.imports,
    version: P.version,
    features: FX,
    tables,
    where: "auto",
    outsideTieNames: { [ot.ties[0].key]: "Water Heater Cutout Reference" },
  });
  assert.ok(custom.code.includes('"Name" : "Water Heater Cutout Reference", "Filter" : EntityType.EDGE'));
  assert.ok(custom.code.includes('cPoint(context, id + "Fcpoint00000001", { "entities" : qUnion([definition.extTie_1])'));

  const fallback = Core.generate({
    name: "Kitchen Base",
    typeName: "Kitchen Base",
    imports: P.imports,
    version: P.version,
    features: FX,
    tables,
    where: "auto",
  });
  assert.ok(fallback.code.includes('"Name" : "Outside edge reference'));
});

test("v2.6 DXF to Origin transform is detected and emitted after Sketch 1", () => {
  const { Core, tables } = loadFrontendCore();
  const show = `
FeatureScript 3149;
import(path : "onshape/std/geometry.fs", version : "3149.0");
const initialGuess1 = { "ptOrig000001" : [-2.0, -1.0], "ptRef0000001" : [-1.0, -1.0] };
const initialGuess2 = { "locPt0000001" : [0.0, 1.0] };
export const build = defineFeature(function(context is Context, id is Id, definition is map)
    {
        var features = {};
        features.Fsk100000000001_1 = function(id) {
            var pl_query;
            pl_query = qCreatedBy(makeId("Top"), EntityType.FACE);
            annotation { "Feature Name" : "Sketch 1" }
            var sketch = newSketch(context, id + "Fsk100000000001_1", { "sketchPlane" : qUnion([pl_query]), "disableImprinting" : false });
            skPoint(sketch, "ptOrig000001", { "construction" : false });
            skPoint(sketch, "ptRef0000001", { "construction" : false });
            skSetInitialGuess(sketch, initialGuess1);
            skSolve(sketch);
        };
        try(features.Fsk100000000001_1(id));
        features.Fdxf00000000001_1 = function(id) {
            var dxf_query;
            dxf_query = qBodyType(qCreatedBy(id + "Fsk100000000001_1", EntityType.EDGE), BodyType.WIRE);
            var orig_query;
            orig_query = qCompressed(1.0,"%B5$QueryM5Sa$entityTypeBa$EntityTypeS6$VERTEXSb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.6$Fsk100000000001_1wireOpS9$queryTypeSd$SKETCH_ENTITYSe$sketchEntityIdSc$ptOrig000001",id);
            annotation { "Feature Name" : "DXF to Origin" }
            d52b::v1::e1::m1::cabinetDxfToOrigin(context, id + "Fdxf00000000001_1", { "dxf" : qUnion([dxf_query]), "originPoint" : qUnion([orig_query]), "alignToRef" : true, "squareUp" : false });
        };
        try(features.Fdxf00000000001_1(id));
        features.Fsk200000000002_2 = function(id) {
            var pl_query;
            pl_query = qCreatedBy(makeId("Top"), EntityType.FACE);
            var ref_query;
            ref_query = qCompressed(1.0,"%B5$QueryM5Sa$entityTypeBa$EntityTypeS6$VERTEXSb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.6$Fsk100000000001_1wireOpS9$queryTypeSd$SKETCH_ENTITYSe$sketchEntityIdSc$ptRef0000001",id);
            annotation { "Feature Name" : "Sketch 2" }
            var sketch = newSketch(context, id + "Fsk200000000002_2", { "sketchPlane" : qUnion([pl_query]), "disableImprinting" : false });
            skPoint(sketch, "locPt0000001", { "construction" : false });
            skConstraint(sketch, "C1", { "constraintType" : ConstraintType.COINCIDENT, "externalFirst" : qUnion([ref_query]), "localSecond" : "locPt0000001" });
            skSetInitialGuess(sketch, initialGuess2);
            skSolve(sketch);
        };
        try(features.Fsk200000000002_2(id));
    });
`;
  const P = Core.parseShowCode(show);
  const info = Core.findDxfToOriginFor(P.features[0], P.features);
  assert.ok(info);
  assert.equal(info.angDeg, 90);

  const FX = P.features.map((f) => ({ f, include: f.sketchLike, rows: Core.buildRows(f, tables) }));
  const res = Core.generate({ name: "Test Cab", typeName: "Test Cab", imports: P.imports, version: P.version, features: FX, tables, where: "auto" });
  assert.ok(res.code.includes('opTransform(context, id + "Fdxf00000000001_1"'));
  assert.ok(res.code.includes("90 * degree"));
});
