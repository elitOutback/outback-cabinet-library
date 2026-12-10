// Round 57 (Dec 10 2026): Mid Stile / Rail in the shared preset core. Eli's report (screenshots 1-4): the list showed the tool's internal boxes
// (splitIsRail, splitOpenWD ...), left out "Opening size from that edge to the rail" because it was 12 in (= the default), and offered nothing
// inside "Add member" (More mid stiles / rails). No Onshape calls.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import core, { presetTables } from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { check as checkFs, toolNames } from "./helpers/fs-std-check.mjs";

const NS = "d52b729297d7bedfdf422e4c7::vff5739410926518bb187cd6a::efe69c4a464aa738d9c37f58f::m61b8abc6ece07be78f836078::";
const RAIL = "FVuUT9hgr0MnqPs_4", STILE = "FjtS0YGyPGkGdpU_3";
const len = (value) => `{ 'value' : try(${value} * inch), 'expression' : "${value} in" }.value`;
const base = readFileSync(new URL("./fixtures/presets/r56_storage_console_real_show.txt", import.meta.url), "utf8");
const stdFeatures = JSON.parse(readFileSync(new URL("./fixtures/fs_std_features.json", import.meta.url), "utf8"));

function setKey(show, fid, key, text) {
  return show.split("\n").map((line) => {
    if (!/cabinetMidSplit\(/.test(line) || line.indexOf(fid) < 0) return line;
    const at = line.indexOf(`"${key}" : `);
    assert.ok(at >= 0, `no key ${key}`);
    let i = at + key.length + 5, depth = 0;
    for (; i < line.length; i++) {
      const ch = line[i];
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch)) { if (depth === 0) break; depth--; } else if (ch === "," && depth === 0) break;
    }
    return `${line.slice(0, at)}"${key}" : ${text}${line.slice(i)}`;
  }).join("\n");
}
function member({ place = "FROM_LOW", dist = 8, through = true } = {}) {
  return `[{ "mEdge" : qUnion([qv1_query]), "mCount" : 1, "mMulti" : false, "mTwo" : false, "mOpenOn" : false, "mOpenSize" : ${len(12)}, "mOpenShift" : ${len(0)}, "mCustom" : false, "mFromHigh" : false, "mFirst" : ${len(12)}, "mGap" : ${len(12)}, "mPlace" : ${NS}MidMorePlace.${place}, "mOffset" : ${len(0)}, "mDistance" : ${len(dist)}, "mOverrideWidth" : false, "mWidth" : ${len(2)}, "mThrough" : ${through}, "mSkip" : qUnion([]) }]`;
}
const midOf = (show, fid) => {
  const feature = core.parseShowCode(show).features.find((x) => x.fid === fid);
  return { feature, rows: core.buildRows(feature, presetTables) };
};
const listed = (rows) => rows.filter(core.isListed).map((row) => row.key);
function generate(show, typeName, pick) {
  const parsed = core.parseShowCode(show), groups = core.groupCabinets(parsed);
  const features = parsed.features.filter((feature) => feature.callee).map((feature) => ({ f: feature, rows: core.buildRows(feature, presetTables), include: false }));
  core.includeFor(features, groups, groups.cabinets[0].id);
  pick(features);
  return core.generate({ name: "Preset CTEST", typeName, imports: parsed.imports, version: parsed.version, features, tables: presetTables, where: "other" });
}

let screen12 = setKey(base, RAIL, "railDistance", len(12));
screen12 = setKey(setKey(screen12, RAIL, "splitOpenWD", len(18.081583)), RAIL, "splitOpenWU", len(18.081583));
const withMember = setKey(screen12, RAIL, "moreSplits", member());

test("the vendored tables know the tools' hidden boxes and dialog wording", () => {
  const hidden = Object.keys(presetTables.dialog.cabinetMidSplit).filter((key) => presetTables.dialog.cabinetMidSplit[key].h).sort();
  assert.deepEqual(hidden, ["splitCanBot", "splitCanLeft", "splitCanRight", "splitCanTop", "splitIsRail", "splitMulti", "splitTwo"]);
  assert.equal(presetTables.dialog.cabinetMidSplit.railDistance.n, "Opening size from that edge to the rail");
  assert.equal(presetTables.dialogItems.cabinetMidSplit.moreSplits.i, "member");
  assert.ok(presetTables.shownWhen.cabinetMidSplit.splitOpenWD, "splitOpenWD shows only behind a switch");
});

test("screenshots 1-2: the list is Place and the 12 in opening size, with no internal boxes", () => {
  const { feature, rows } = midOf(screen12, RAIL);
  assert.deepEqual(listed(rows), ["railPlace", "railDistance"]);
  const distance = rows.find((row) => row.key === "railDistance");
  assert.equal(distance.isDefault, true);
  assert.equal(distance.activeInput, true);
  assert.deepEqual(distance.activeBy, ["Place"]);
  assert.equal(core.niceCaption(distance, feature.name), "Opening size from that edge to the rail = 12 in");
  assert.equal(core.niceCaption(rows.find((row) => row.key === "railPlace"), feature.name), "Place = From bottom");
  for (const key of ["splitIsRail", "splitMulti", "splitTwo", "splitCanTop"]) assert.equal(rows.find((row) => row.key === key).internal, true, key);
  assert.equal(rows.find((row) => row.key === "splitOpenWD").offByToggle, true);
});

test("a placement of Center at the defaults lists nothing; the other switched-on inputs are listed", () => {
  const center = setKey(screen12, RAIL, "railPlace", `${NS}MidRailPlace.CENTER`);
  assert.deepEqual(listed(midOf(center, RAIL).rows), []);
  assert.deepEqual(listed(midOf(setKey(center, RAIL, "railOffset", len(2)), RAIL).rows), ["railOffset"]);
  assert.ok(listed(midOf(setKey(screen12, RAIL, "splitOverrideWidth", "true"), RAIL).rows).includes("splitWidth"));
  const fillers = ["splitOpenS", "splitOpenSW", "splitFillLeft", "splitFillRight"].reduce((text, key) => setKey(text, STILE, key, key === "splitOpenS" ? "true" : len(key === "splitOpenSW" ? 12 : 3)), base);
  const keys = listed(midOf(fillers, STILE).rows);
  assert.ok(keys.includes("splitOpenSW") && !keys.includes("splitFillLeft") && !keys.includes("splitFillRight"));
});

test("screenshots 3-4: the Add member settings are listed in the dialog's words", () => {
  const list = midOf(withMember, RAIL).rows.find((row) => row.key === "moreSplits");
  assert.equal(list.listName, "More mid stiles / rails");
  assert.deepEqual(list.itemRows.filter(core.isListed).map((row) => row.itemKey), ["mPlace", "mDistance", "mThrough"]);
  const row = (key) => list.itemRows.find((item) => item.itemKey === key);
  assert.equal(core.niceCaption(row("mPlace")), "Member 1 \u00b7 Place = From left / bottom");
  assert.equal(core.niceCaption(row("mDistance")), "Member 1 \u00b7 Opening size from that edge = 8 in");
  assert.equal(row("mMulti").internal && row("mTwo").internal, true);
  assert.equal(row("mWidth").offByToggle && row("mOffset").offByToggle, true);
  const atDefault = midOf(setKey(screen12, RAIL, "moreSplits", member({ dist: 12 })), RAIL).rows.find((r) => r.key === "moreSplits");
  assert.ok(atDefault.itemRows.filter(core.isListed).map((item) => item.itemKey).includes("mDistance"), "a member at 12 in still lists its size");
});

test("adjustable member values become boxes of the preset, read by the member in the call", () => {
  const result = generate(withMember, "ssm", (features) => {
    const x = features.find((item) => item.f.fid === RAIL);
    x.include = true;
    const list = x.rows.find((row) => row.key === "moreSplits");
    for (const key of ["mDistance", "mPlace"]) list.itemRows.find((item) => item.itemKey === key).expose = true;
    x.rows.find((row) => row.key === "railDistance").expose = true;
  });
  assert.match(result.code, /"mDistance" : definition\.p\d+_moreSplits_1_mDistance/);
  assert.match(result.code, /"mPlace" : \w+_toMidMorePlace\(definition\.p\d+_moreSplits_1_mPlace\)/);
  assert.match(result.code, /isLength\(definition\.p\d+_moreSplits_1_mDistance, \{ \(inch\) : \[-1000, 8, 1000\] \}/);
  assert.match(result.code, /"Name" : "Mid Stile \/ Rail - Member 1 - Opening size from that edge"/);
  const ids = [...result.code.matchAll(/^\s*(?:isLength|isInteger|isReal|isAngle)\(definition\.(\w+),|^\s*definition\.(\w+) is \w+;/gm)].map((m) => m[1] || m[2]);
  assert.equal(new Set(ids).size, ids.length, "each box is declared once");
  const box = result.manifest.params.find((param) => /_moreSplits_1_mDistance$/.test(param.id));
  assert.equal(box.default, 8);
  assert.equal(result.manifest.params.find((param) => /_railDistance$/.test(param.id)).default, 12);
  assert.deepEqual(checkFs(result.code, { extraNames: toolNames(presetTables).concat(stdFeatures, ["transform"]) }), []);
  assert.equal(result.notes.filter((note) => /^PROBLEM/.test(note)).length, 0);
});

test("Keep unticked inside a member uses the tool's default; nothing ticked leaves the member as saved", () => {
  const dropped = generate(withMember, "ssm2", (features) => {
    const x = features.find((item) => item.f.fid === RAIL);
    x.include = true;
    x.rows.find((row) => row.key === "moreSplits").itemRows.find((item) => item.itemKey === "mThrough").keep = false;
  });
  const code = dropped.code.split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n");
  assert.match(code, /"mThrough" : false \}\]/);
  const plain = generate(withMember, "ssm3", (features) => { features.find((item) => item.f.fid === RAIL).include = true; });
  assert.doesNotMatch(plain.code, /_moreSplits_/);
  assert.match(plain.code, /"mDistance" : \{ 'value' : try\(8 \* inch\)/);
});
