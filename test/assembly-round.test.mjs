import assert from "node:assert/strict";
import test from "node:test";
import {
  assemblyCallCount,
  cabinetNumberFromConnectors,
  compositesFor,
  limitFor,
  mateFeature,
  tabName,
  templatesFrom,
  unitsFromConnectors,
} from "../supabase/functions/_shared/assembly-plan.mjs";
import { groupCabinets } from "../supabase/functions/_shared/cabinet-graph.mjs";
import { isBuiltInBackLeftConnector } from "../supabase/functions/_shared/connectors.mjs";
import { planSave } from "../supabase/functions/_shared/feature-copy.mjs";
import { jobFeatures } from "./fixtures.mjs";

test("save drops the built-in Back left corner connector and adds one Front center", () => {
  const cabinet = groupCabinets(jobFeatures()).cabinets[0];
  cabinet.features.push(
    { featureId: "Fback", featureType: "mateConnector", name: "Back left corner", parameters: [] },
    { featureId: "Fkeep", featureType: "mateConnector", name: "Center-Center", parameters: [] },
  );
  const plan = planSave({ cabinet, namespaceFor: (ns) => ns });
  assert.equal(plan.ok, true, plan.error);
  const names = plan.items.map((item) => item.name);
  assert.equal(names.includes("Back left corner"), false);
  assert.equal(names.filter((name) => name === "Front center").length, 1);
  assert.equal(names.includes("Center-Center"), true);
  assert.equal(isBuiltInBackLeftConnector({ featureType: "mateConnector", name: "Center-Center" }), false);
});

test("tool connectors pair into units with the right mate and limit", () => {
  const connectors = [
    { id: "F1.unit0.mc", name: "Cab 3 Door 1 Hinge" },
    { id: "F1.unit0.mcOpen", name: "Cab 3 Door 1 Hinge Opening" },
    { id: "F2.unit0.mc", name: "Cab 3 Drawer 1 Slide" },
    { id: "F2.unit0.mcOpen", name: "Cab 3 Drawer 1 Slide Opening" },
    { id: "F3", name: "Center-Center" },
  ];
  const units = unitsFromConnectors(connectors);
  assert.deepEqual(units.map((unit) => [unit.name, unit.role, unit.pairs[0].kind]), [
    ["Cab 3 Door 1", "door", "revolute"],
    ["Cab 3 Drawer 1", "drawer", "slider"],
  ]);
  assert.equal(cabinetNumberFromConnectors(connectors), "3");
  assert.equal(tabName("3", "drawer", "Cab 3 Drawer 1"), "Cab 3 - Drawer 1");
  assert.equal(limitFor("revolute", { "Hinge Angle": "110" }), "110 deg");
  assert.equal(limitFor("revolute", {}), "110 deg");
  assert.equal(limitFor("slider", { "Drawer Extension": "15" }), "15 in");
  const slider = mateFeature({ name: "s", kind: "slider", unitSide: { featureId: "a", path: ["x", "y"] }, boxSide: { featureId: "b", path: ["z", "w"] }, limitExpression: "15 in" });
  const ids = slider.feature.parameters.map((p) => p.parameterId);
  assert.ok(ids.includes("limitZMax") && !ids.includes("limitAxialZMax"));
  const hinge = mateFeature({ name: "h", kind: "revolute", unitSide: { featureId: "a", path: ["x"] }, boxSide: { featureId: "b", path: ["z"] }, limitExpression: "110 deg" });
  assert.ok(hinge.feature.parameters.some((p) => p.parameterId === "limitAxialZMax" && p.expression === "110 deg"));
  assert.equal(hinge.feature.parameters[1].queries[0].btType, "BTMPartStudioMateConnectorQuery-1324");
  assert.equal(assemblyCallCount({ unitCount: 3, createJob: true }), 21);
});

test("the box and unit composites are found by name", () => {
  const parts = [
    { partId: "A", bodyType: "composite", name: "Kitchen Base (#13)" },
    { partId: "B", bodyType: "composite", name: "Cab 13 Drawer 1" },
    { partId: "C", bodyType: "solid", name: "Cab 13 Drawer 1" },
    { partId: "D", bodyType: "composite", name: "Vanity (#130)" },
  ];
  const { box, unitParts } = compositesFor(parts, "13", [{ name: "Cab 13 Drawer 1" }]);
  assert.equal(box.partId, "A");
  assert.equal(unitParts.get("Cab 13 Drawer 1").partId, "B");
});

test("drawing templates: .dwt files, Landscape Letter first", () => {
  const list = templatesFrom([
    { id: "1".repeat(24), elementType: "BLOB", name: "CABINETS - PORTRAIT LETTER.dwt" },
    { id: "2".repeat(24), elementType: "BLOB", name: "CABINETS - LANDSCAPE LETTER.dwt" },
    { id: "3".repeat(24), elementType: "BLOB", name: "notes.pdf" },
    { id: "4".repeat(24), elementType: "APPLICATION", dataType: "onshape-app/drawing", name: "1492 COACHWORKS" },
  ], "d".repeat(24), "w".repeat(24));
  assert.deepEqual(list.map((row) => row.name), ["CABINETS - LANDSCAPE LETTER", "1492 COACHWORKS", "CABINETS - PORTRAIT LETTER"]);
});
