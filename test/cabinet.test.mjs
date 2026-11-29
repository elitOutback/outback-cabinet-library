import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { groupCabinets, isJobSettingsFeature, listStyleChoices, planInsert, planSave } from "../supabase/functions/_shared/feature-copy.mjs";
import { buildLibraryPayload, publicLibrary } from "../supabase/functions/_shared/library-view.mjs";
import { extractSelection } from "../supabase/functions/_shared/selection.mjs";
import { collectToolStamp, parseNamespace, pickLatestVersion, retargetNamespace } from "../supabase/functions/_shared/tool-version.mjs";

const elementId = "a".repeat(24);
const oldMicro = "b".repeat(24);
const nextMicro = "c".repeat(24);

function sketch(overrides = {}) {
  return {
    btType: "BTMSketch-151",
    featureType: "newSketch",
    featureId: "sketch1",
    name: "Sink base",
    parameters: [
      {
        btType: "BTMParameterQueryList-148",
        parameterId: "sketchPlane",
        queries: [{ btType: "BTMIndividualQuery-138", deterministicIds: ["TOPFACE"] }],
      },
    ],
    entities: [
      { btType: "BTMSketchPoint-158", entityId: "backLeft", name: "Back left", x: 0, y: 1 },
      { btType: "BTMSketchPoint-158", entityId: "frontRight", name: "front right", x: 0.9144, y: 0 },
    ],
    constraints: [
      { btType: "BTMSketchConstraint-2", constraintType: "FIX", entityId: "fix1", parameters: [] },
      {
        btType: "BTMSketchConstraint-2",
        constraintType: "LENGTH",
        entityId: "len1",
        parameters: [
          { btType: "BTMParameterString-149", parameterId: "localFirst", value: "line1" },
          { btType: "BTMParameterQuantity-147", parameterId: "length", expression: "36 in" },
        ],
      },
      {
        btType: "BTMSketchConstraint-2",
        constraintType: "COINCIDENT",
        entityId: "ext1",
        parameters: [{ btType: "BTMParameterQueryList-148", parameterId: "externalSecond", queries: [] }],
      },
    ],
    ...overrides,
  };
}

function cabinetFeature() {
  return {
    btType: "BTMFeature-134",
    featureType: "cabinetShape",
    featureId: "shape1",
    name: "Cabinet Shape 1",
    namespace: `e${elementId}::m${oldMicro}`,
    parameters: [
      {
        btType: "BTMParameterQueryList-148",
        parameterId: "jobSettings",
        queries: [{ btType: "BTMIndividualQuery-138", featureId: "jobLib" }],
      },
      {
        btType: "BTMParameterEnum-145",
        parameterId: "doorStyle",
        parameterName: "Door style",
        enumName: "DoorStyle",
        value: "Shaker",
      },
      {
        btType: "BTMParameterEnum-145",
        parameterId: "room",
        parameterName: "Room",
        enumName: "Room",
        value: "Kitchen",
      },
    ],
  };
}

test("groups cabinets on top-level sketches and keeps a plus-sketch with the previous cabinet", () => {
  const features = [
    { featureId: "job1", name: "01 Job Settings", featureType: "jobSettings", parameters: [] },
    sketch(),
    cabinetFeature(),
    { btType: "BTMSketch-151", featureType: "newSketch", featureId: "extra", name: "+ Door opening", entities: [] },
    { btType: "BTMSketch-151", featureType: "newSketch", featureId: "next", name: "Pantry base", entities: [] },
  ];
  const grouped = groupCabinets(features);
  assert.equal(grouped.jobSettingsFeatureId, "job1");
  assert.equal(grouped.cabinets.length, 2);
  assert.deepEqual(grouped.cabinets[0].features.map((feature) => feature.featureId), ["sketch1", "shape1", "extra"]);
  assert.equal(grouped.cabinets[1].id, "next");
  assert.equal(isJobSettingsFeature(features[0]), true);
});

test("insert remaps job settings, moves the named back-left corner, and updates the tool microversion", () => {
  const plan = planInsert({
    cabinetFeatures: [sketch(), cabinetFeature()],
    libraryJobSettingsId: "jobLib",
    targetJobSettingsId: "jobTarget",
    room: "Bath",
    planeName: "Top",
    planeFaceId: "JCC",
    worldPoint: { x: 2, y: 3, z: 9 },
    toolElementIds: [elementId],
    nextMicroversion: nextMicro,
    retargetTools: true,
  });
  assert.equal(plan.ok, true);
  const placed = plan.features[0];
  const corner = placed.entities.find((entity) => entity.entityId === "backLeft");
  assert.equal(corner.x, 2);
  assert.equal(corner.y, 3);
  assert.equal(placed.constraints.some((constraint) => constraint.constraintType === "FIX"), false);
  assert.equal(placed.constraints.some((constraint) => constraint.constraintType === "LENGTH"), true);
  assert.equal(placed.constraints.some((constraint) => constraint.constraintType === "COINCIDENT"), false);
  assert.equal(placed.parameters.find((param) => param.parameterId === "sketchPlane").queries[0].deterministicIds[0], "JCC");
  const shape = plan.features[1];
  assert.equal(shape.parameters.find((param) => param.parameterId === "jobSettings").queries[0].featureId, "jobTarget");
  assert.equal(shape.parameters.find((param) => param.parameterId === "room").value, "Bath");
  assert.equal(shape.namespace, `e${elementId}::m${nextMicro}`);
  assert.equal(plan.toolChanges[0].from, oldMicro);
  assert.notEqual(shape.featureId, "shape1");
});

test("an unrecognized namespace is left unchanged", () => {
  const result = retargetNamespace("local-feature", { elementIds: [elementId], nextMicroversion: nextMicro });
  assert.equal(result.updated, false);
  assert.equal(result.reason, "unrecognized");
  const parsed = parseNamespace(`e${elementId}::m${oldMicro}`);
  assert.equal(parsed.elementId, elementId);
  assert.equal(parsed.microversionId, oldMicro);
});

test("save keeps checked styles, drops unchecked ones, and stamps the tool version", () => {
  const features = [sketch(), cabinetFeature()];
  const styles = listStyleChoices(features);
  assert.ok(styles.some((style) => style.parameterId === "doorStyle"));
  const keep = styles.filter((style) => style.parameterId !== "doorStyle").map((style) => `${style.featureId}:${style.parameterId}`);
  const plan = planSave({
    cabinetFeatures: features,
    selectedFeatureIds: ["sketch1", "shape1"],
    keepStyleKeys: keep,
    sourceJobSettingsId: "jobLib",
    libraryJobSettingsId: "jobOnTab",
    name: "36 sink",
    savedAt: "2026-11-29T00:00:00.000Z",
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.features[0].name, "36 sink");
  const shape = plan.features[1];
  assert.equal(shape.parameters.some((param) => param.parameterId === "doorStyle"), false);
  assert.equal(shape.parameters.find((param) => param.parameterId === "jobSettings").queries[0].featureId, "jobOnTab");
  const stamp = JSON.parse(plan.features[0].parameters.find((param) => param.parameterId === "outbackToolStamp").value);
  assert.equal(stamp.namespaces.cabinetShape, `e${elementId}::m${oldMicro}`);
  assert.deepEqual(collectToolStamp([cabinetFeature()]).namespaces.cabinetShape, `e${elementId}::m${oldMicro}`);
});

test("save refuses a cabinet with the base sketch unchecked", () => {
  const plan = planSave({
    cabinetFeatures: [sketch(), cabinetFeature()],
    selectedFeatureIds: ["shape1"],
    keepStyleKeys: [],
  });
  assert.equal(plan.ok, false);
});

test("library payload treats part studios as categories and feature studios as tools", () => {
  const payload = buildLibraryPayload({
    elements: [
      { id: "e1", name: "Kitchen Base", elementType: "PARTSTUDIO" },
      { id: "e2", name: "01 Job Settings", elementType: "FEATURESTUDIO" },
      { id: "e3", name: "Notes", elementType: "DOCUMENT" },
    ],
    featuresByElementId: {
      e1: [
        { featureId: "job1", name: "01 Job Settings", featureType: "jobSettings" },
        sketch(),
        cabinetFeature(),
      ],
    },
  });
  assert.equal(payload.categories.length, 1);
  assert.equal(payload.categories[0].cabinets[0].name, "Sink base");
  assert.match(payload.categories[0].cabinets[0].sizeLabel, /36"/);
  assert.equal(payload.toolStudios[0].name, "01 Job Settings");
  const pub = publicLibrary({ ...payload, documentId: "d", workspaceId: "w", microversion: "m", fromCache: true });
  assert.equal(pub.categories[0].cabinets[0].features, undefined);
  assert.equal(pub.fromCache, true);
});

test("latest version prefers createdAt, otherwise the last entry", () => {
  assert.equal(pickLatestVersion([
    { id: "old", name: "A", microversion: "1".repeat(24), createdAt: "2020-01-01T00:00:00Z" },
    { id: "new", name: "B", microversion: "2".repeat(24), createdAt: "2026-01-01T00:00:00Z" },
  ]).name, "B");
  assert.equal(pickLatestVersion([{ id: "only", name: "Solo", microversion: "3".repeat(24) }]).id, "only");
});

test("selection parsing accepts documented id fields and ignores a pending pick", () => {
  assert.equal(extractSelection({ messageName: "SELECTION", selections: [{ selectionId: "JHD", entityType: "VERTEX" }] }).id, "JHD");
  assert.equal(extractSelection({ selections: [{ id: "abc" }] }).id, "abc");
  assert.equal(extractSelection({ statusCode: "PENDING", selections: [{ entityId: "nope" }] }), null);
  const browserCopy = readFileSync(new URL("../frontend/js/selection.js", import.meta.url), "utf8");
  const sharedCopy = readFileSync(new URL("../supabase/functions/_shared/selection.mjs", import.meta.url), "utf8");
  assert.equal(browserCopy, sharedCopy);
});
