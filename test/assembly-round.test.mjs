import assert from "node:assert/strict";
import test from "node:test";
import { assemblyPlan, partsOnlyInsertCalls, unitsFromConnectors } from "../supabase/functions/_shared/assembly-plan.mjs";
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

test("full assembly call count matches its step list and does not create a second Job", () => {
  const names = ["Cab 3 Door 1 Hinge", "Cab 3 Door 1 Hinge Opening", "Center-Center"];
  assert.equal(unitsFromConnectors(names).length, 1);
  const plan = assemblyPlan({
    cabinetNumber: "3",
    connectorNames: names,
    elementNames: ["Job"],
    template: { documentId: "a".repeat(24), workspaceId: "b".repeat(24), elementId: "c".repeat(24) },
  });
  assert.equal(plan.createJob, false);
  assert.equal(plan.folders, "name-prefix");
  assert.equal(plan.names.cabinet, "Cab 3");
  assert.equal(plan.names.units[0], "Cab 3 - Door 1");
  assert.equal(plan.calls, plan.steps.length);
  assert.equal(plan.calls, 15);
  assert.equal(partsOnlyInsertCalls({ featureCount: 8, usesConnector: true, toolLookup: false }), 11);
});
