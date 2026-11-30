import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCallCount,
  bulkMetadataBody,
  cabinetsFromScans,
  jobScanScript,
  NAME_PROPERTY_ID,
  parseScan,
} from "../supabase/functions/_shared/assembly-plan.mjs";
import { tabUpdateFeatures } from "../supabase/functions/_shared/server.mjs";

const scanValue = [
  [
    ["F1.unit0", "Cab 8 Door 1 Hinge"],
    ["F1.unit0.open", "Cab 8 Door 1 Hinge Opening"],
    ["F2.unit0", "Cab 8 Drawer 1 Slide"],
    ["F2.unit0.open", "Cab 8 Drawer 1 Slide Opening"],
  ],
  [
    ["JHD", "Storage Console (#8)", "56788", "Storage Console (#8)", "Maple", "56788", null, null, "110"],
    ["JHE", "Cab 8 Door 1", null, null, null, null, null, null, null],
    ["JHF", "Cab 8 Drawer 1", null, null, null, null, null, "18", null],
    ["JHG", "Sofa Fascia (#9)", "56788", "Sofa Fascia (#9)", null, null, null, null, null],
  ],
];

test("one scan reads connectors and composite parts with their titles", () => {
  const scan = parseScan(scanValue);
  assert.equal(scan.connectors.length, 4);
  assert.equal(scan.composites.length, 4);
  assert.equal(scan.composites[0].properties["Hinge Angle"], "110");
  assert.equal(scan.composites[2].properties["Drawer Extension"], "18");
  assert.equal("Title 3" in scan.composites[1].properties, false);
  assert.match(jobScanScript(), /6b0dd0fd68c73aa5f731fd16/);
  assert.deepEqual(parseScan(null), { connectors: [], composites: [] });
});

test("cabinets come out of the scans, box-only cabinets included", () => {
  const cabs = cabinetsFromScans([{ elementId: "E1", scan: parseScan(scanValue) }]);
  assert.deepEqual(cabs.map((cab) => cab.number), ["8", "9"]);
  assert.equal(cabs[0].box.partId, "JHD");
  assert.deepEqual(cabs[0].units.map((unit) => unit.part.partId).sort(), ["JHE", "JHF"]);
  assert.deepEqual(cabs[1].units, []);
  assert.equal(cabs[1].elementId, "E1");
});

test("the same cabinet number in two tabs is built once, from the first tab", () => {
  const scan = parseScan(scanValue);
  const cabs = cabinetsFromScans([{ elementId: "A", scan }, { elementId: "B", scan }]);
  assert.equal(cabs.length, 2);
  assert.ok(cabs.every((cab) => cab.elementId === "A"));
});

test("build call count: few calls per cabinet", () => {
  // 3 studios scanned, Medicine (1 door), Storage Console (3 doors), Sofa (none), new Job
  const cabinets = [{ pairs: 1 }, { pairs: 3 }, { pairs: 0 }];
  assert.equal(buildCallCount({ partStudios: 3, cabinets, createJob: true }), 3 + 1 + 4 + 6 + 3 + 3);
  assert.equal(buildCallCount({ partStudios: 1, cabinets: [], createJob: true }), 2);
  assert.equal(buildCallCount({ partStudios: 1, cabinets: [{ pairs: 2, drawing: false }], createJob: false }), 1 + 1 + 4 + 2);
});

test("titles and tab names for many tabs go in one metadata body", () => {
  const body = bulkMetadataBody("https://cad.onshape.com", "D", "W", [
    { elementId: "A1", properties: [{ propertyId: NAME_PROPERTY_ID, value: "Cab 8 - Storage Console" }] },
    { elementId: "A2", properties: [] },
  ]);
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].href, "https://cad.onshape.com/api/metadata/d/D/w/W/e/A1");
});

test("a copied tab is tied to the job: Job Settings synced, room set, other cabinets suppressed", () => {
  const ns = `d${"a".repeat(24)}::v${"b".repeat(24)}::e${"c".repeat(24)}::m${"d".repeat(24)}`;
  const jobNs = `d${"a".repeat(24)}::v${"f".repeat(24)}::e${"c".repeat(24)}::m${"e".repeat(24)}`;
  const category = {
    jobSettingsFeatureId: "FJS",
    cabinets: [
      { id: "sofa", features: [{ featureId: "FJS", featureType: "cabinetJobSettings", namespace: ns }, { featureId: "Fsofa", featureType: "cabinetShape", namespace: ns, parameters: [{ parameterId: "roomTyped", value: "", nodeId: "n1" }] }] },
      { id: "steps", features: [{ featureId: "FJS", featureType: "cabinetJobSettings", namespace: ns }, { featureId: "Fsteps", featureType: "cabinetShape", namespace: ns }] },
    ],
  };
  const cabinet = category.cabinets[0];
  const job = { jobSettings: { featureType: "cabinetJobSettings", namespace: jobNs, parameters: [{ btType: "BTMParameterQuantity-147", parameterId: "cabStart", expression: "1" }, { btType: "BTMParameterString-149", parameterId: "projectNumber", value: "56788" }] } };
  const isRoot = (f) => f.featureType === "cabinetShape";
  cabinet.features[1].name = "#cabLabel Cabinet Shape";
  category.cabinets[1].features[1].name = "#cabLabel Cabinet Shape";
  const out = tabUpdateFeatures({ category, cabinet, job, number: 9, room: "Bunk" });
  const settings = out.features.find((row) => row.featureId === "FJS");
  assert.equal(out.synced, true);
  assert.equal(settings.namespace, ns);
  assert.equal(settings.parameters.find((p) => p.parameterId === "cabStart").expression, "9");
  assert.equal(out.features.find((row) => row.featureId === "Fsofa").parameters[0].value, "Bunk");
  assert.equal(out.suppressed, 1);
  assert.equal(out.features.find((row) => row.featureId === "Fsteps").suppressed, true);
  assert.equal(out.features.some((row) => row.featureId === "FJS" && row.suppressed), false);
  void isRoot;
});
