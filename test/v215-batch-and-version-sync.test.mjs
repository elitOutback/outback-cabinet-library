import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(__dirname, '..');

function loadTables() {
  const raw = fs.readFileSync(path.join(repo, 'frontend/js/preset-maker-tables.js'), 'utf8');
  const ctx = { window: {} };
  vm.runInNewContext(raw, ctx);
  return ctx.window.TABLES;
}

test('v2.15: toolsVersionId matches boxesToolsVersions[0] and studioVersions are valid 24-hex IDs', () => {
  const T = loadTables();
  assert.match(T.toolsVersionId, /^[0-9a-f]{24}$/, 'toolsVersionId must be a 24-hex Onshape version ID');
  assert.ok(Array.isArray(T.boxesToolsVersions) && T.boxesToolsVersions.length >= 1, 'boxesToolsVersions non-empty');
  assert.equal(T.toolsVersionId, T.boxesToolsVersions[0], 'toolsVersionId must match boxesToolsVersions[0] (prevents Module not found)');
  for (const [eid, mv] of Object.entries(T.studioVersions || {})) {
    assert.match(eid, /^[0-9a-f]{24}$/, 'element ID ' + eid);
    assert.match(mv, /^[0-9a-f]{24}$/, 'microversion ID for ' + eid);
  }
});

test('v2.15: updatePreset adds beginCabinetBatch/endCabinetBatch and removes qEverything solidCount', async () => {
  const T = loadTables();
  const cctx = { window: {} }; vm.runInNewContext(fs.readFileSync(path.join(repo, 'frontend/js/preset-maker-core.js'), 'utf8'), cctx); const core = cctx.window.PresetCore;
  const sample = [
    'FeatureScript 3149;',
    'import(path : "onshape/std/geometry.fs", version : "3149.0");',
    'import(path : "52b729297d7bedfdf422e4c7/25d31e183b291194b31cb991/fe69c4a464aa738d9c37f58f", version : "8a8988ca63e040e1fa0a93dc");',
    'function sampleCab_solidCount(context is Context) returns number { return size(evaluateQuery(context, qBodyType(qEverything(EntityType.BODY), BodyType.SOLID))); }',
    'function sampleCab_noteReset(context is Context) { setVariable(context, "presetNotes", []); setVariable(context, "presetParts", []); setVariable(context, "presetPartsNow", sampleCab_solidCount(context)); }',
    'function sampleCab_collect(context is Context, toolId is Id, toolName is string) {',
    '    try silent {',
    '        const nowCount = sampleCab_solidCount(context);',
    '        var before = nowCount;',
    '        var partsList = [];',
    '        try silent { before = getVariable(context, "presetPartsNow"); partsList = getVariable(context, "presetParts"); }',
    '        partsList = append(partsList, toolName ~ " +" ~ (nowCount - before));',
    '        setVariable(context, "presetParts", partsList);',
    '        setVariable(context, "presetPartsNow", nowCount);',
    '    }',
    '}',
    'function sampleCab_noteFlush(context is Context, id is Id) {}',
    'annotation { "Feature Type Name" : "Sample Cab" }',
    'export const sampleCab = defineFeature(function(context is Context, id is Id, definition is map)',
    '    precondition {}',
    '    {',
    '        var presetStage = "starting";',
    '        var presetStageId = undefined;',
    '        try',
    '        {',
    '        sampleCab_noteReset(context);',
    '        cabinetShape(context, id + "s1", {});',
    '        sampleCab_collect(context, id + "s1", "Step 1");',
    '        sampleCab_noteFlush(context, id);',
    '        }',
    '        catch (presetError)',
    '        {',
    '            throw presetError;',
    '        }',
    '    });'
  ].join('\n');
  const U = core.parsePresetCode(sample, T);
  const res = core.updatePreset(U, { tables: T });
  assert.ok(res.code.includes('beginCabinetBatch(context);'), 'adds beginCabinetBatch');
  assert.ok(res.code.includes('endCabinetBatch(context, id + "presetBatch");'), 'adds endCabinetBatch');
  assert.ok(res.code.includes('resetCabinetBatch(context);'), 'adds resetCabinetBatch in catch');
  assert.ok(!res.code.includes('sampleCab_solidCount'), 'drops unused solidCount helper');
  assert.ok(res.code.includes('qCreatedBy(toolId, EntityType.BODY)'), 'uses O(1) qCreatedBy in collect');
  assert.ok(res.code.includes('52b729297d7bedfdf422e4c7/' + T.toolsVersionId + '/fe69c4a464aa738d9c37f58f'), 'updates import to toolsVersionId');
});

test('v2.16: updated presets end the cabinet batch even when Show build details is off', async () => {
  const T = loadTables();
  const cctx = { window: {} }; vm.runInNewContext(fs.readFileSync(path.join(repo, 'frontend/js/preset-maker-core.js'), 'utf8'), cctx); const core = cctx.window.PresetCore;
  for (const src of ['/workspace/bub19sc/sc.fs', '/workspace/bub19sc/sofa.fs', '/workspace/bub19sc/dwc.fs']) {
    if (!fs.existsSync(src)) continue;
    const U = core.parsePresetCode(fs.readFileSync(src, 'utf8'), T);
    const code = core.updatePreset(U, { tables: T }).code;
    const lines = code.split('\n');
    const i = lines.findIndex(l => l.includes('endCabinetBatch(context, id + "presetBatch")'));
    assert.ok(i > 0, src + ': has endCabinetBatch');
    assert.ok(!/showBuildDetails == true/.test(lines[i - 1]), src + ': endCabinetBatch must not sit under the Show build details guard');
    assert.equal(lines[i].search(/\S/), 8, src + ': endCabinetBatch at preset body level');
    assert.ok(code.includes('beginCabinetBatch(context);'), src + ': begins batch');
  }
});

test('v2.17: updated presets skip per-step _collect queries when Show build details is off', async () => {
  const T = loadTables();
  const cctx = { window: {} }; vm.runInNewContext(fs.readFileSync(path.join(repo, 'frontend/js/preset-maker-core.js'), 'utf8'), cctx); const core = cctx.window.PresetCore;
  for (const src of ['/workspace/bub19sc/sc.fs', '/workspace/bub19sc/sofa.fs', '/workspace/bub19sc/dwc.fs']) {
    if (!fs.existsSync(src)) continue;
    const U = core.parsePresetCode(fs.readFileSync(src, 'utf8'), T);
    const code = core.updatePreset(U, { tables: T }).code;
    assert.ok(code.includes('setVariable(context, "presetCollectOn", definition.showBuildDetails == true);'), src + ': sets presetCollectOn');
    assert.ok(code.includes('collectOn = getVariable(context, "presetCollectOn") == true'), src + ': gates _collect on presetCollectOn');
  }
});

test('v2.18: moreSplits supports Line up with another member or edge (mMatch) and points at Dec 30 - cabinet fixes', () => {
  const raw = fs.readFileSync(new URL('../frontend/js/preset-maker-tables.js', import.meta.url), 'utf8');
  const T = JSON.parse(raw.match(/window\.TABLES\s*=\s*(\{.*\});?\s*$/s)[1]);
  assert.ok(T.boxesToolsVersions.includes('594007bdcb13909e3d97742c'));
  assert.equal(T.itemDefaults.cabinetMidSplit.moreSplits.mMatch.v, false);
  assert.equal(T.itemDefaults.cabinetMidSplit.moreSplits.mMatchSide.e, 'FFMatchSide');
  assert.equal(T.itemDefaults.cabinetMidSplit.moreSplits.mMatchOffset.v, 0);
  assert.deepEqual(T.shownWhenItems.cabinetMidSplit.moreSplits.mMatchTo, [['!definition.mMulti', 'definition.mMatch']]);
  assert.deepEqual(T.shownWhenItems.cabinetMidSplit.moreSplits.mPlace, [['!definition.mMulti', '!definition.mMatch']]);
});

test('v2.19: shelf pins default 2 in, squareEdges & CabSquareMode wired, points at Dec 31 release', () => {
  const raw = fs.readFileSync(new URL('../frontend/js/preset-maker-tables.js', import.meta.url), 'utf8');
  const T = JSON.parse(raw.match(/window\.TABLES\s*=\s*(\{.*\});?\s*$/s)[1]);
  assert.ok(T.boxesToolsVersions.includes('acb8cc3518ad14063d07fcaf'));
  assert.equal(T.defaults.cabinetInterior.frontSetback.v, 2);
  assert.equal(T.defaults.cabinetInterior.backSetback.v, 2);
  assert.deepEqual(T.enums.CabSquareMode.map(x => x.id), ['PARALLEL', 'PERPENDICULAR']);
  assert.equal(T.itemDefaults.cabinetShape.squareEdges.sqMode.e, 'CabSquareMode');
  assert.equal(T.itemDefaults.cabinetShape.squareEdges.sqMode.v, 'PERPENDICULAR');
  assert.deepEqual(T.shownWhen.cabinetShape.squareEdges, [['definition.shapeFrom == CabShapeFrom.TOP']]);
  const coreSrc = fs.readFileSync(new URL('../frontend/js/preset-maker-core.js', import.meta.url), 'utf8');
  assert.ok(coreSrc.includes('FN_moveSquares'));
  assert.ok(coreSrc.includes("row.key === 'squareEdges'"));
});

test('v2.20: points at Dec 31 - separate face frame composites', () => {
  const raw = fs.readFileSync(new URL('../frontend/js/preset-maker-tables.js', import.meta.url), 'utf8');
  const T = JSON.parse(raw.match(/window\.TABLES\s*=\s*(\{.*\});?\s*$/s)[1]);
  assert.equal(T.toolsVersionId, '79975ef682398406932e5891');
  assert.equal(T.boxesToolsVersions[0], T.toolsVersionId);
  assert.deepEqual(T.studioVersions, {"fe69c4a464aa738d9c37f58f":"5bf4a35fb894d934a66a013c","c69226653dc3174e811b39ca":"18d1dcc03caf1aebe6ddb36f","a9493b0fe94c196a7eb0623f":"fad7274be9be3e6d2d258163","94df0b0a588208923f6c4d36":"fc0cab5ed2476274ca375315","210a372760a051f9dfd28532":"17140b232dd4c596e0883a83","fd07c7ef60e74e42eafdda62":"3fa294fe102ee7a7150d6887","08c9d78d2c7f27cd02908d96":"bcbd48f362f9150c7d869d2c","345038e1e5f6d290c85a006a":"26d7e2fee1e7deffc585b9da"});
  const coreSrc = fs.readFileSync(new URL('../frontend/js/preset-maker-core.js', import.meta.url), 'utf8');
  assert.ok(coreSrc.includes('endCabinetBatch'));
});
