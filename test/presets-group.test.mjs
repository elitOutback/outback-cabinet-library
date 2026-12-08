import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import core, { presetTables as T } from "../supabase/functions/_shared/preset-core/preset_core.mjs";

const merged = readFileSync(new URL("./fixtures/presets/r55one_group_merged_show.txt", import.meta.url), "utf8");
const meta = JSON.parse(readFileSync(new URL("./fixtures/presets/r55one_group_merged_meta.json", import.meta.url), "utf8"));
const plain = readFileSync(new URL("./fixtures/presets/r55plain_ps2_merged_show.txt", import.meta.url), "utf8");

const blockRe = /^        features\.(\S+) = function\(id\)\n[\s\S]*?^        try\(features\.\1\(id\)\);\n/gm;

function pieces(text) {
  const matches = [...text.matchAll(blockRe)];
  const head = text.slice(0, matches[0].index);
  const tail = text.slice(matches[matches.length - 1].index + matches[matches.length - 1][0].length);
  const blockOf = Object.fromEntries(matches.map((match) => [match[1], match[0]]));
  return { head, tail, blockOf, topIds: matches.map((match) => match[1]) };
}

function rowsOf(parsed) {
  return parsed.features.filter((feature) => feature.callee).map((feature) => ({
    f: feature,
    rows: core.buildRows(feature, T),
    include: core.defaultInclude(feature),
  }));
}

function generate(parsed, rows, name) {
  return core.generate({
    name,
    typeName: name,
    imports: parsed.imports,
    version: parsed.version,
    features: rows,
    tables: T,
    where: "auto",
  });
}

test("each of the 21 cabinets makes the same preset from the group as from its features alone", () => {
  const { head, tail, blockOf, topIds } = pieces(merged);
  const aloneText = (ids) => {
    const jobWide = topIds.filter((id) => /cabinetJobSettings\(|cabinetRoom\(/.test(blockOf[id]));
    return head + [...jobWide, ...ids].map((id) => blockOf[id]).join("") + tail;
  };
  const parsed = core.parseShowCode(merged);
  const grouped = core.groupCabinets(parsed);
  assert.equal(grouped.cabinets.length, 21);
  assert.deepEqual(grouped.cabinets.map((cabinet) => cabinet.ordinal), [...Array(21)].map((_, index) => index + 1));
  assert.ok(grouped.cabinets.some((cabinet) => cabinet.sharedSketches.length > 0));
  assert.ok(grouped.cross.some((item) => item.fn === "cabinetCountertop"));
  assert.equal(grouped.cabinets.some((cabinet) => cabinet.fids.includes(grouped.cross.find((item) => item.fn === "cabinetCountertop").fid)), false);
  assert.ok(grouped.unassigned.some((item) => meta.sections.orphan.includes(item.fid)));
  assert.ok(grouped.notes.some((note) => /not tied to any cabinet/.test(note)));
  assert.equal(grouped.cabinets.some((cabinet) => cabinet.fids.some((id) => {
    const feature = parsed.features.find((item) => item.fid === id);
    return feature.fn === "cabinetJobSettings" || feature.fn === "cabinetRoom";
  })), false);
  const withNative = grouped.cabinets.filter((cabinet) => cabinet.native.length);
  assert.ok(withNative.length >= 5);
  assert.ok(withNative.every((cabinet) => cabinet.native.every((item) => item.copy === true)));
  assert.ok(withNative.every((cabinet) => cabinet.notes.some((note) => /copied into the preset as they were/.test(note))));

  let same = 0;
  const differ = [];
  for (const cabinet of grouped.cabinets) {
    const fullRows = rowsOf(parsed);
    core.includeFor(fullRows, grouped, cabinet.id);
    const fromGroup = generate(parsed, fullRows, "Preset - X");
    const alone = core.parseShowCode(aloneText(cabinet.fids));
    const aloneGroup = core.groupCabinets(alone);
    const aloneRows = rowsOf(alone);
    core.includeFor(aloneRows, aloneGroup, cabinet.id);
    const fromAlone = generate(alone, aloneRows, "Preset - X");
    if (fromGroup.code === fromAlone.code) same += 1;
    else differ.push(cabinet.pickLabel);
    assert.equal(fromGroup.notes.some((note) => /^PROBLEM/.test(note)), false, cabinet.pickLabel);
    assert.equal(fromGroup.manifest.problems.length, 0, cabinet.pickLabel);
    assert.equal(fromGroup.undefinedNames.length, 0, cabinet.pickLabel);
  }
  assert.equal(same, 21, differ.join(", "));

  const packed = core.packPresets(grouped.cabinets.slice(0, 5).map((cabinet, index) => {
    const rows = rowsOf(parsed);
    core.includeFor(rows, grouped, cabinet.id);
    return generate(parsed, rows, `Preset - Cab${index + 1}`).code;
  }));
  assert.equal(packed.problems.length, 0, packed.problems.join("; "));
  assert.equal(core.readManifests(packed.code).length, 5);
});

test("plain Onshape features are copied and geometry.fs is imported", () => {
  const parsed = core.parseShowCode(plain);
  const grouped = core.groupCabinets(parsed);
  const cabinet = grouped.cabinets.find((item) => item.native.some((native) => native.copy && native.fn === "transform")) || grouped.cabinets.find((item) => item.native.some((native) => native.copy));
  assert.ok(cabinet);
  const rows = rowsOf(parsed);
  core.includeFor(rows, grouped, cabinet.id);
  const generated = generate(parsed, rows, "Preset - Plain");
  assert.equal(generated.notes.some((note) => /^PROBLEM/.test(note)), false);
  assert.match(generated.code, /onshape\/std\/geometry\.fs/);
  assert.ok(generated.plainCopied.length > 0);
});
