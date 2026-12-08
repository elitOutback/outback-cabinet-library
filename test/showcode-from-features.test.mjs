import assert from "node:assert/strict";
import test from "node:test";
import core from "../supabase/functions/_shared/preset-core/preset_core.mjs";
import { featuresToShow } from "../supabase/functions/_shared/preset-core/showcode-from-features.mjs";

function manifestOf(show) {
  const grouped = core.groupCabinets(show);
  const included = core.includeFor(show, grouped, grouped.cabinets[0].id);
  return core.generate({
    name: "Preset Codd",
    typeName: "Odd",
    where: "other",
    show: included.text,
    features: included.features,
  }).manifest;
}

function boxes(manifest) {
  return manifest.parameters.filter((param) => !param.id.startsWith("plan") && param.id !== "sizePrefix" && param.id !== "room")
    .map((param) => [param.id, param.type, param.default]);
}

test("converted features JSON and hand-written show code produce the same boxes", () => {
  const jsonShow = featuresToShow([{
    featureId: "Fodd",
    name: "Odd cabinet",
    featureType: "cabinetShape",
    parameters: [
      { parameterId: "cabinetName", btType: "BTMParameterString-149", value: "Odd" },
      { parameterId: "width", btType: "BTMParameterQuantity-147", expression: "36 in" },
      { parameterId: "cabinetType", btType: "BTMParameterEnum-145", enumName: "Cabinet type", value: "BASE" },
    ],
  }]);
  const hand = `// @feature ${JSON.stringify({ id: "Fodd", type: "cabinetShape", name: "Odd cabinet", suppressed: false, ns: "-" })}
cabinetShape(context is Context, id + "Fodd", {
  "cabinetName" : "Odd",
  "width" : "36 in",
  "cabinetType" : "Cabinet type.BASE"
});
`;
  const fromJson = manifestOf(jsonShow);
  const fromHand = manifestOf(hand);
  assert.deepEqual(boxes(fromJson), boxes(fromHand));
  assert.equal(fromJson.featureType, fromHand.featureType);
});

test("sketch dimension expressions are kept in the show code", () => {
  const show = featuresToShow([{
    featureId: "Fsk",
    name: "Plan",
    featureType: "newSketch",
    entities: [{ entityId: "line1", startPoint: { x: 0, y: 0 }, endPoint: { x: 36, y: 0 }, isConstruction: false }],
    constraints: [{ entityId: "dim1", constraintType: "DISTANCE", parameters: [{ parameterId: "length", expression: "#cabWidth" }] }],
  }]);
  assert.match(show, /skLineSegment/);
  assert.match(show, /"expression" : "#cabWidth"/);
  assert.match(show, /"construction" : false/);
});

test("a 15-cabinet Part Studio groups into 15 cabinets", () => {
  const features = [];
  for (let index = 0; index < 15; index += 1) {
    const id = `Fcab_${index}`;
    features.push({
      featureId: id,
      name: `Cabinet ${index + 1}`,
      featureType: "cabinetShape",
      parameters: [{ parameterId: "cabinetName", btType: "BTMParameterString-149", value: `Cabinet ${index + 1}` }],
    });
    features.push({
      featureId: `Fframe_${index}`,
      name: "Face frame",
      featureType: "cabinetFaceFrame",
      namespace: "e333333333333333333333333::m444444444444444444444444",
      parameters: [{ parameterId: "shape", btType: "BTMParameterQueryList-148", queries: [{ featureId: id }] }],
    });
  }
  const grouped = core.groupCabinets(featuresToShow(features));
  assert.equal(grouped.cabinets.length, 15);
  grouped.cabinets.forEach((cabinet, index) => {
    assert.equal(cabinet.featureIds.includes(`Fframe_${index}`), true);
    assert.equal(cabinet.featureIds.includes(`Fcab_${index}`), true);
  });
});
