import assert from "node:assert/strict";
import test from "node:test";
import { groupCabinets, planInsert, planSave, remapFeatureRefs } from "../supabase/functions/_shared/feature-copy.mjs";
import {
  compositePartQueryString,
  connectorInSketch,
  matchPicksScript,
  namedConnectorFeature,
  namedConnectorsOf,
  sketchPointIds,
  sketchPointQueryString,
  sketchEntityQueryString,
  sketchCurveIds,
} from "../supabase/functions/_shared/connectors.mjs";
import { buildLibraryPayload, folderIndex, publicLibrary } from "../supabase/functions/_shared/library-view.mjs";
import { sketchEntityOfQuery, splitCompressed } from "../supabase/functions/_shared/query-codec.mjs";
import { parseNs } from "../supabase/functions/_shared/namespaces.mjs";
import { jobFeatures } from "./fixtures.mjs";

const namespaceFor = (ns) => (parseNs(ns)?.kind === "local" ? `d${"a".repeat(24)}::v${"b".repeat(24)}::e${"c".repeat(24)}::m${"d".repeat(24)}` : ns);

// Written by Onshape for Eli's "Front Left Corner" connector on Storage Console (CABINET LIBRARY).
const ELI_ORIGIN = 'query=qCompressed(1.0,"%B5$QueryM5Sa$entityTypeBa$EntityTypeS6$VERTEXSb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.6$FdJnBmtqls3NwN3_0wireOpS9$queryTypeSd$SKETCH_ENTITYSe$sketchEntityIdSc.1.5$RK46sVRHE0YK0start",id);';
const ELI_OWNER = 'query=qCompressed(1.0,"%B5$QueryM4Sa$entityTypeBa$EntityTypeS4$BODYSb$historyTypeS8$CREATIONSb$operationIdB2$IdA1S11.9.15$F3j46aXPV6ng3C6_0compositeopCreateCompositePartS9$queryTypeS5$DUMMY",id);';

test("new connector picks are written exactly the way Onshape wrote Eli's own", () => {
  assert.equal(sketchPointQueryString("FdJnBmtqls3NwN3_0", "RK46sVRHE0YK.0.start"), ELI_ORIGIN);
  assert.equal(compositePartQueryString("F3j46aXPV6ng3C6_0"), ELI_OWNER);
  assert.deepEqual(sketchEntityOfQuery(ELI_ORIGIN), { entityId: "RK46sVRHE0YK.0.start", sketchFeatureId: "FdJnBmtqls3NwN3_0" });
  const feature = namedConnectorFeature({ name: "Front Left Corner", sketchFeatureId: "FdJnBmtqls3NwN3_0", pointId: "RK46sVRHE0YK.0.start", rootFeatureId: "F3j46aXPV6ng3C6_0" });
  assert.equal(feature.featureType, "mateConnector");
  const enums = Object.fromEntries(feature.parameters.filter((item) => item.enumName).map((item) => [item.parameterId, item.enumName]));
  assert.deepEqual(enums, {
    originType: "OriginCreationType",
    entityInferenceType: "EntityInferenceType",
    rotationType: "RotationType",
    attachmentOption: "AttachmentOption",
    secondaryAxisType: "MateConnectorAxisType",
  });
  assert.throws(() => sketchPointQueryString("bad id!", "x.start"));
});

function withConnector() {
  const features = jobFeatures();
  const sketch = features.find((feature) => feature.featureId === "FsketchA00000000_1");
  const point = sketchPointIds(sketch)[0];
  const connector = namedConnectorFeature({ name: "Front Right", sketchFeatureId: sketch.featureId, pointId: point, rootFeatureId: "FshapeA000000000_1" });
  connector.featureId = "FmcA000000000000_9";
  const at = features.findIndex((feature) => feature.featureId === "FshapeA000000000_1");
  features.splice(at + 1, 0, connector);
  return { features, sketch, point };
}

test("a named connector belongs to its cabinet and shows in the library with the tab folders", () => {
  const { features } = withConnector();
  const grouped = groupCabinets(features);
  const cabinet = grouped.cabinets.find((item) => item.rootId === "FshapeA000000000_1");
  assert.ok(cabinet.features.some((feature) => feature.featureId === "FmcA000000000000_9"));
  assert.deepEqual(namedConnectorsOf(cabinet), [{ id: "FmcA000000000000_9", name: "Front Right" }]);
  const folders = {
    btType: "BTElementGroup-1458",
    groupName: "",
    groups: [
      { btType: "BTElementGroup-1458", groupName: "Gooseneck", groups: [
        { btType: "BTElementGroup-1458", groupName: "Uppers", groups: [{ btType: "BTDocumentElementReference-2484", elementId: "e2" }] },
        { btType: "BTDocumentElementReference-2484", elementId: "e1" },
      ] },
      { btType: "BTDocumentElementReference-2484", elementId: "e3" },
    ],
  };
  const index = folderIndex(folders);
  assert.deepEqual(index.get("e2"), { path: ["Gooseneck", "Uppers"], order: 0 });
  assert.deepEqual(index.get("e3").path, []);
  const elements = ["e3", "e1", "e2"].map((id) => ({ id, name: `Tab ${id}`, elementType: "PARTSTUDIO" }));
  const payload = publicLibrary(buildLibraryPayload({ elements, featuresByElementId: { e1: features, e2: [], e3: [] }, folders }));
  assert.deepEqual(payload.categories.map((category) => [category.elementId, category.folderPath.join("/")]), [["e2", "Gooseneck/Uppers"], ["e1", "Gooseneck"], ["e3", ""]]);
  const card = payload.categories[1].cabinets.find((item) => item.id === "FshapeA000000000_1");
  assert.deepEqual(card.connectors, [{ id: "FmcA000000000000_9", name: "Front Right" }]);
  assert.equal(payload.hasFolders, true);
});

test("insert by a connector puts that point, not the back left corner, on the pick", () => {
  const { features } = withConnector();
  const cabinet = groupCabinets(features).cabinets.find((item) => item.rootId === "FshapeA000000000_1");
  const corner = planInsert({ cabinet, pickId: "JHO", namespaceFor });
  const byConnector = planInsert({ cabinet, pickId: "JHO", namespaceFor, anchorPoint: { x: 0.5, y: -0.25, dz: 0, name: "Front Right" } });
  assert.equal(byConnector.ok, true, byConnector.error);
  assert.equal(byConnector.placements[0].corner, "connector:Front Right");
  const original = features.find((feature) => feature.featureId === "FsketchA00000000_1").entities[0].geometry;
  const moved = byConnector.items[0].feature.entities[0].geometry;
  assert.ok(Math.abs(moved.pntX - (original.pntX - 0.5)) < 1e-12 && Math.abs(moved.pntY - (original.pntY + 0.25)) < 1e-12);
  assert.notDeepEqual(corner.items[0].feature.entities[0].geometry, moved);
  const mate = byConnector.items[0].feature.subFeatures.find((sub) => sub.featureType === "mateConnector");
  assert.deepEqual(mate.parameters.find((item) => item.parameterId === "originQuery").queries[0].deterministicIds, ["JHO"]);
  // the connector itself is copied and follows the new sketch id
  const copied = byConnector.items.find((item) => item.sourceId === "FmcA000000000000_9");
  const remapped = remapFeatureRefs(structuredClone(copied.feature), new Map([["FsketchA00000000_1", "Fnew0000000000_0"]]));
  assert.ok(splitCompressed(remapped.parameters.find((item) => item.parameterId === "originQuery").queries[0].queryString).body.includes("Fnew0000000000_0"));
});

test("save adds the new named connectors after the cabinet, re-pointed when posted", () => {
  const features = jobFeatures();
  const cabinet = groupCabinets(features).cabinets.find((item) => item.rootId === "FshapeA000000000_1");
  const sketch = features.find((feature) => feature.featureId === "FsketchA00000000_1");
  const added = namedConnectorFeature({ name: "Back Right", sketchFeatureId: sketch.featureId, pointId: sketchPointIds(sketch)[1], rootFeatureId: "FshapeA000000000_1" });
  const plan = planSave({ cabinet, namespaceFor, connectors: [added] });
  assert.equal(plan.ok, true, plan.error);
  const last = plan.items[plan.items.length - 1];
  assert.equal(last.name, "Back Right");
  assert.equal(last.sourceId, null);
  const posted = remapFeatureRefs(structuredClone(last.feature), new Map([["FsketchA00000000_1", "Fs1"], ["FshapeA000000000_1", "Fr1"]]));
  const queries = posted.parameters.flatMap((item) => item.queries || []).map((query) => splitCompressed(query.queryString).body);
  assert.ok(queries[0].includes("Fs1wireOp") && queries[1].includes("Fr1composite"));
});

test("connector spot in sketch coordinates and the pick-matching script", () => {
  const local = connectorInSketch({ c: [1, 2, 3], o: [0.5, 1, 3], n: [0, 0, 1], x: [1, 0, 0] });
  assert.deepEqual(local, { x: 0.5, y: 1, dz: 0 });
  assert.equal(connectorInSketch({ c: [1, 2, 3] }), null);
  const script = matchPicksScript(["JFU"], [{ featureId: "FsketchA00000000_1", entities: [{ startPointId: "a.start", endPointId: "a.end" }] }]);
  assert.ok(script.includes('"transientId" : pick') && script.includes('["FsketchA00000000_1", "a.start"]'));
  assert.throws(() => matchPicksScript(["bad id\""], []));
});

test("a connector can sit on any point or line of the cabinet's sketches", () => {
  const edge = sketchEntityQueryString("F2BRHIJ7mc8SHqZ_70", "J6QycfFV1JXq.bottom", "EDGE");
  assert.ok(edge.includes("EDGE") && !edge.includes("VERTEX"));
  assert.deepEqual(sketchEntityOfQuery(edge), { entityId: "J6QycfFV1JXq.bottom", sketchFeatureId: "F2BRHIJ7mc8SHqZ_70" });
  assert.equal(sketchEntityQueryString("FdJnBmtqls3NwN3_0", "RK46sVRHE0YK.0.start", "VERTEX"), ELI_ORIGIN);
  assert.throws(() => sketchEntityQueryString("FdJnBmtqls3NwN3_0", "x", "FACE"));
  const mid = namedConnectorFeature({ name: "Center-Center", sketchFeatureId: "F2BRHIJ7mc8SHqZ_70", edgeId: "J6QycfFV1JXq.bottom", inference: "MID_POINT", rootFeatureId: "FQA8mmSOdrz1QlO_70" });
  const byId = Object.fromEntries(mid.parameters.map((item) => [item.parameterId, item]));
  assert.equal(byId.entityInferenceType.value, "MID_POINT");
  assert.equal(byId.originQuery.queries[0].queryString, edge);
  const arc = namedConnectorFeature({ name: "Hole", sketchFeatureId: "F2BRHIJ7mc8SHqZ_70", edgeId: "c1", inference: "CENTER" });
  assert.equal(Object.fromEntries(arc.parameters.map((item) => [item.parameterId, item])).entityInferenceType.value, "CENTER");

  const sketch = {
    featureId: "F2BRHIJ7mc8SHqZ_70",
    entities: [
      { btType: "BTMSketchCurveSegment-155", entityId: "J6QycfFV1JXq.bottom", startPointId: "J6QycfFV1JXq.bottom.start", endPointId: "J6QycfFV1JXq.bottom.end", isConstruction: true },
      { btType: "BTMSketchCurve-4", entityId: "c1", centerId: "c1.center" },
      { btType: "BTMSketchPoint-158", entityId: "AYsRAtO3mUlq.middle", isConstruction: true },
    ],
  };
  assert.deepEqual(sketchPointIds(sketch), ["J6QycfFV1JXq.bottom.start", "J6QycfFV1JXq.bottom.end", "c1.center", "AYsRAtO3mUlq.middle"]);
  assert.deepEqual(sketchCurveIds(sketch), ["J6QycfFV1JXq.bottom", "c1"]);
  const script = matchPicksScript(["ZoTBo", "AYsRAtO3mUlq.middle"], [sketch]);
  assert.match(script, /"AYsRAtO3mUlq\.middle"/);
  assert.match(script, /var curves = \[\["F2BRHIJ7mc8SHqZ_70", "J6QycfFV1JXq\.bottom"\]/);
  assert.match(script, /MID_POINT/);
});

test("a midpoint connector is re-pointed to the posted sketch too", () => {
  const features = jobFeatures();
  const cabinet = groupCabinets(features).cabinets.find((item) => item.rootId === "FshapeA000000000_1");
  const added = namedConnectorFeature({ name: "Front Middle", sketchFeatureId: "FsketchA00000000_1", edgeId: "FsketchA00000000_1front", inference: "MID_POINT", rootFeatureId: "FshapeA000000000_1" });
  const plan = planSave({ cabinet, namespaceFor, connectors: [added] });
  assert.equal(plan.ok, true, plan.error);
  const last = plan.items[plan.items.length - 1];
  const posted = remapFeatureRefs(structuredClone(last.feature), new Map([["FsketchA00000000_1", "Fs1"], ["FshapeA000000000_1", "Fr1"]]));
  const origin = posted.parameters.find((item) => item.parameterId === "originQuery").queries[0].queryString;
  assert.ok(splitCompressed(origin).body.includes("Fs1wireOp") && origin.includes("EDGE"));
});
