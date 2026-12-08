import assert from "node:assert/strict";
import test from "node:test";
import core from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";

/**
 * A synthetic Part Studio with the same situations as the 21-cabinet check:
 * many cabinets, a shared sketch, a countertop across two, an orphan,
 * a copied transform, and Job Settings that must not be copied.
 * The shop's r55one_group_merged_show.txt was not on this machine.
 */
function studio() {
  const features = [
    { featureId: "Fjob", name: "01 Job Settings", featureType: "cabinetJobSettings", parameters: [] },
    { featureId: "FvarUsed", name: "#cabWidth", featureType: "assignVariable", parameters: [
      { parameterId: "variableName", btType: "BTMParameterString-149", value: "cabWidth" },
      { parameterId: "value", btType: "BTMParameterString-149", value: "36 in" },
    ] },
    { featureId: "FvarIdle", name: "#unusedWidth", featureType: "assignVariable", parameters: [
      { parameterId: "variableName", btType: "BTMParameterString-149", value: "unusedWidth" },
      { parameterId: "value", btType: "BTMParameterString-149", value: "1 in" },
    ] },
    { featureId: "Fshared", name: "Shared plan", featureType: "newSketch", entities: [
      { entityId: "a", startPoint: { x: 0, y: 0 }, endPoint: { x: 10, y: 0 } },
    ] },
  ];
  for (let index = 0; index < 21; index += 1) {
    const sketch = index < 2 ? "Fshared" : `Fsk_${index}`;
    if (index >= 2) {
      features.push({ featureId: sketch, name: index === 5 ? "Plan" : `Sketch ${index}`, featureType: "newSketch" });
    }
    features.push({
      featureId: `Fshape_${index}`,
      name: `Cabinet ${index + 1}`,
      featureType: "cabinetShape",
      namespace: "e333333333333333333333333::m444444444444444444444444",
      parameters: [
        { parameterId: "cabinetName", btType: "BTMParameterString-149", value: index === 4 ? "Steps" : `Cabinet ${index + 1}` },
        { parameterId: "plan", btType: "BTMParameterQueryList-148", queries: [{ featureId: sketch }] },
        ...(index === 0 ? [{ parameterId: "width", btType: "BTMParameterString-149", value: "#cabWidth" }] : []),
      ],
    });
    features.push({
      featureId: `Fframe_${index}`,
      name: "Face frame",
      featureType: "cabinetFaceFrame",
      namespace: "e999999999999999999999999::m444444444444444444444444",
      parameters: [{ parameterId: "shape", btType: "BTMParameterQueryList-148", queries: [{ featureId: `Fshape_${index}` }] }],
    });
  }
  features.push({
    featureId: "Ftop",
    name: "Countertop",
    featureType: "cabinetCountertop",
    namespace: "eaaaaaaaaaaaaaaaaaaaaaaac::m444444444444444444444444",
    parameters: [{ parameterId: "cabinets", btType: "BTMParameterQueryList-148", queries: [{ featureId: "Fshape_0" }, { featureId: "Fshape_1" }] }],
  });
  features.push({
    featureId: "Forphan",
    name: "Orphan frame",
    featureType: "cabinetFaceFrame",
    namespace: "e999999999999999999999999::m444444444444444444444444",
    parameters: [],
  });
  features.push({
    featureId: "Fxform",
    name: "Turn the box",
    featureType: "transform",
    parameters: [{ parameterId: "entities", btType: "BTMParameterQueryList-148", queries: [{ featureId: "Fshape_5" }] }],
  });
  return features;
}

test("21 cabinets keep their own features, and the preset matches the features alone", () => {
  const features = studio();
  const show = featuresToShow(features);
  const grouped = core.groupCabinets(show);
  assert.equal(grouped.cabinets.length, 21);
  const byOriginal = new Map(features.map((feature) => [feature.featureId, feature]));
  for (const cabinet of grouped.cabinets) {
    const included = core.includeFor(show, grouped, cabinet.id);
    const alone = featuresToShow(included.features.map((feature) => byOriginal.get(feature.id)).filter(Boolean).concat(
      features.filter((feature) => feature.featureType === "cabinetJobSettings"),
    ));
    const aloneGroup = core.groupCabinets(alone);
    const fromAll = core.generate({
      name: `Preset C${cabinet.id}`,
      typeName: cabinet.name,
      where: "other",
      features: included.features,
      show: included.text,
      toolImports: imports(),
    });
    const aloneIncluded = core.includeFor(alone, aloneGroup, cabinet.id);
    const fromAlone = core.generate({
      name: `Preset C${cabinet.id}`,
      typeName: cabinet.name,
      where: "other",
      features: aloneIncluded.features,
      show: aloneIncluded.text,
      toolImports: imports(),
    });
    assert.equal(fromAll.code, fromAlone.code, cabinet.label);
    assert.equal(fromAll.code.includes("cabinetJobSettings"), false);
    assert.equal(fromAll.notes.some((note) => note.startsWith("PROBLEM")), false);
  }
  const shared = grouped.cabinets.filter((cabinet) => cabinet.sharedSketchCount > 0);
  assert.ok(shared.length >= 2);
  assert.match(shared[0].notes.join(" "), /Shares \d+ sketch/);
  const names = grouped.warnings.map((warning) => warning.name);
  assert.ok(names.includes("Countertop"));
  assert.ok(names.includes("Orphan frame"));
  for (const cabinet of grouped.cabinets) {
    assert.equal(cabinet.featureIds.includes("Ftop"), false);
    assert.equal(cabinet.featureIds.includes("Forphan"), false);
    assert.equal(cabinet.featureIds.includes("Fjob"), false);
  }
  const turned = grouped.cabinets.find((cabinet) => cabinet.id === "Fshape_5");
  assert.equal(turned.native.some((item) => item.type === "transform" && item.copy === true), true);
  const preset = core.generate({
    name: "Preset Cturn",
    typeName: turned.name,
    where: "other",
    ...core.includeFor(show, grouped, turned.id),
    toolImports: imports(),
  });
  assert.match(preset.code, /transform\(context is Context, id \+ "Fxform"/);
  assert.match(preset.code, /onshape\/std\/geometry\.fs/);
  const first = grouped.cabinets.find((cabinet) => cabinet.id === "Fshape_0");
  assert.match(first.notes.join(" "), /unusedWidth/);
});

function imports() {
  return {
    "333333333333333333333333": { documentId: "52b729297d7bedfdf422e4c7", versionId: "111111111111111111111111", microversion: "444444444444444444444444", elementId: "fe69c4a464aa738d9c37f58f" },
    "999999999999999999999999": { documentId: "52b729297d7bedfdf422e4c7", versionId: "111111111111111111111111", microversion: "444444444444444444444444", elementId: "999999999999999999999999" },
  };
}
