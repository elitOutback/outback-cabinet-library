import assert from "node:assert/strict";
import test from "node:test";
import { groupCabinets, planInsert, planSave, remapFeatureRefs, roomNamesOf, roomOf } from "../supabase/functions/_shared/feature-copy.mjs";
import { displayFeatureName } from "../supabase/functions/_shared/cabinet-graph.mjs";
import { idsInQueryString, remapQueryString, splitCompressed, tokenize, untokenize } from "../supabase/functions/_shared/query-codec.mjs";
import { collectNamespaces, externalNs, localNs, parseNs } from "../supabase/functions/_shared/namespaces.mjs";
import { listOverrides, specIndex } from "../supabase/functions/_shared/overrides.mjs";
import { buildLibraryPayload, publicJob, publicLibrary } from "../supabase/functions/_shared/library-view.mjs";
import { extractSelection } from "../frontend/js/selection.js";
import { CASE_EL, CASE_MV, LOCAL_CASE, LOCAL_OPEN, OPEN_EL, OPEN_MV, TOOLS_DOC, deflated, jobFeatures, q, specs } from "./fixtures.mjs";

const IN = 0.0254;
const VERSION = "942bc679af59fa9d5ce9e7a3";
const saveNamespaces = new Map([
  [LOCAL_CASE, externalNs(TOOLS_DOC, VERSION, CASE_EL, CASE_MV)],
  [LOCAL_OPEN, externalNs(TOOLS_DOC, VERSION, OPEN_EL, OPEN_MV)],
]);
const namespaceFor = (ns) => (saveNamespaces.has(ns) ? saveNamespaces.get(ns) : parseNs(ns)?.kind === "local" ? null : ns);

function allQueries(value, out = []) {
  if (Array.isArray(value)) value.forEach((item) => allQueries(item, out));
  else if (value && typeof value === "object") {
    if (value.btType === "BTMIndividualQuery-138") out.push(value);
    Object.values(value).forEach((item) => allQueries(item, out));
  }
  return out;
}

test("query strings round-trip and feature ids are swapped with their new length", () => {
  const plain = q("FshapeA000000000_1", { sketchEntityId: "abc" });
  const body = splitCompressed(plain).body;
  assert.equal(untokenize(tokenize(body)), body);
  const packed = deflated(plain);
  assert.equal(splitCompressed(packed).body, body);
  const ids = new Set(["FshapeA000000000_1", "Fother"]);
  assert.deepEqual([...idsInQueryString(packed, ids)], ["FshapeA000000000_1"]);
  const swapped = remapQueryString(packed, new Map([["FshapeA000000000_1", "Fnew_7"]]));
  assert.equal(swapped.ok, true);
  assert.equal(swapped.changed, true);
  assert.match(swapped.queryString, /S6\.6\$Fnew_7wireOp/);
  assert.equal(untokenize(tokenize(splitCompressed(swapped.queryString).body)), splitCompressed(swapped.queryString).body);
});

test("a cabinet is its Cabinet Shape plus everything built on it, drawers included", () => {
  const grouped = groupCabinets(jobFeatures());
  assert.equal(grouped.jobSettingsFeatureId, "FjobSettings0000_0");
  assert.equal(grouped.cabinets.length, 2);
  const [sink, pantry] = grouped.cabinets;
  assert.equal(sink.label, "Sink base [1]");
  assert.deepEqual(sink.features.map((feature) => feature.featureId), [
    "FsketchA00000000_1",
    "FshapeA000000000_1",
    "FframeA000000000_2",
    "FsketchB00000000_3",
    "FobstacleA000000_3",
    "FdrawerA00000000_4",
  ]);
  assert.equal(pantry.name, "Tall pantry");
  assert.equal(displayFeatureName(sink.features[2], sink.label), "Sink base [1] cabinetFaceFrame");
});

test("library payload skips sketches left without a Cabinet Shape and hides suppressed cabinets", () => {
  const features = jobFeatures();
  features.push({ btType: "BTMSketch-151", featureType: "newSketch", featureId: "Forphan", name: "#cabLabel Cabinet Shape", parameters: [], entities: [] });
  features.find((feature) => feature.featureId === "FshapeC000000000_5").suppressed = true;
  const payload = buildLibraryPayload({
    elements: [{ id: "c".repeat(24), name: "Kitchen Base", elementType: "PARTSTUDIO" }],
    featuresByElementId: { ["c".repeat(24)]: features },
  });
  const shown = publicLibrary(payload).categories[0];
  assert.deepEqual(shown.cabinets.map((cabinet) => cabinet.name), ["Sink base"]);
  assert.equal(shown.cabinets[0].hasDrawersOrDoors, true);
  assert.equal(shown.cabinets[0].room, "");
});

test("save points the tools at a saved version, sits the cabinet on the origin, and keeps the room by name", () => {
  const features = jobFeatures();
  const grouped = groupCabinets(features);
  const plan = planSave({
    cabinet: grouped.cabinets[0],
    sourceJobSettingsId: grouped.jobSettingsFeatureId,
    libraryJobSettingsId: "FlibJob",
    namespaceFor,
    roomNames: roomNamesOf(features[0]),
  });
  assert.equal(plan.ok, true, plan.error);
  assert.equal(plan.items.length, 7);
  for (const item of plan.items) assert.equal(item.feature.featureId, undefined);
  const namespaces = collectNamespaces(plan.items.map((item) => item.feature));
  assert.ok([...namespaces].every((ns) => ns === "" || ns.startsWith(`d${TOOLS_DOC}::v${VERSION}::`)), [...namespaces].join(" "));
  for (const query of allQueries(plan.items.map((item) => item.feature))) {
    if (query.queryString) assert.deepEqual(query.deterministicIds || [], []);
  }
  const sketch = plan.items[0].feature;
  const mate = sketch.subFeatures.find((sub) => sub.featureType === "mateConnector");
  assert.ok(mate, "base sketch gets its own mate connector");
  const origin = mate.parameters.find((item) => item.parameterId === "originQuery").queries[0];
  assert.match(origin.queryString, /makeId\("Origin"\)/);
  const plane = sketch.parameters.find((item) => item.parameterId === "sketchPlane").queries[0].queryString;
  assert.ok(plane.includes(mate.featureId));
  // back left corner (x -40, y 43: front edge is the y 20 side) is now at 0,0
  const xs = sketch.entities.flatMap((entity) => [entity.geometry.pntX]);
  const ys = sketch.entities.flatMap((entity) => [entity.geometry.pntY]);
  assert.ok(Math.abs(Math.min(...xs)) < 1e-9 && Math.abs(Math.max(...ys)) < 1e-9);
  assert.ok(Math.abs(Math.max(...xs) - 24 * IN) < 1e-9);
  const shape = plan.items[1].feature;
  assert.equal(shape.parameters.find((item) => item.parameterId === "roomTyped").value, "Main");
  assert.deepEqual(shape.parameters.find((item) => item.parameterId === "roomRef").queries, []);
  assert.equal(plan.items[3].faceSketch, true);
  assert.equal(plan.main.sourceId, "FsketchA00000000_1");
});

test("save stops with a clear error when a tool has no saved version", () => {
  const grouped = groupCabinets(jobFeatures());
  const plan = planSave({ cabinet: grouped.cabinets[0], namespaceFor: (ns) => (parseNs(ns)?.kind === "local" ? null : ns) });
  assert.equal(plan.ok, false);
  assert.match(plan.error, /saved version/);
});

test("insert ties the cabinet to the picked point and later features follow Onshape's new ids", () => {
  const library = jobFeatures();
  library[2].parameters.find((item) => item.parameterId === "roomTyped").value = "Main"; // as a saved copy has it
  const grouped = groupCabinets(library);
  const plan = planInsert({ cabinet: grouped.cabinets[0], libraryJobSettingsId: "FjobSettings0000_0", targetJobSettingsId: "FtargetJob", pickId: "JHO", room: "", namespaceFor });
  assert.equal(plan.ok, true, plan.error);
  const mate = plan.items[0].feature.subFeatures.find((sub) => sub.featureType === "mateConnector");
  assert.deepEqual(mate.parameters.find((item) => item.parameterId === "originQuery").queries[0].deterministicIds, ["JHO"]);
  assert.equal(plan.items[1].feature.parameters.find((item) => item.parameterId === "roomTyped").value, "Main", "blank room keeps the saved one");
  const idMap = new Map([["FsketchA00000000_1", "Fposted_1"], ["FshapeA000000000_1", "Fposted_2"]]);
  const frame = remapFeatureRefs(structuredClone(plan.items[2].feature), idMap);
  const text = splitCompressed(frame.parameters[0].queries[0].queryString).body;
  assert.ok(text.includes("Fposted_2") && !text.includes("FshapeA000000000_1"));
  const typed = planInsert({ cabinet: grouped.cabinets[0], room: "Bath", namespaceFor });
  assert.equal(typed.items[1].feature.parameters.find((item) => item.parameterId === "roomTyped").value, "Bath");
});

test("room names come from the Job Settings room plates", () => {
  const features = jobFeatures();
  const names = roomNamesOf(features[0]);
  assert.deepEqual(names, ["Gooseneck", "Main"]);
  assert.equal(roomOf(features[2], names), "Main");
  assert.equal(roomOf(features[8], names), "Gooseneck");
});

test("only settings changed from the tool default are offered, grouped by value", () => {
  const grouped = groupCabinets(jobFeatures());
  const byType = specIndex(specs());
  const sink = listOverrides(grouped.cabinets[0].features, byType);
  assert.equal(sink.specsFound, true);
  assert.deepEqual(sink.groups.map((group) => group.label), ["Leave out bottom: On", "Front type: Drawer"]);
  assert.deepEqual(sink.groups[1].keys, ["FdrawerA00000000_4:frontType"]);
  const job = publicJob(jobFeatures(), (cabinet) => listOverrides(cabinet.features, byType), { FdrawerA00000000_4: { type: "ERROR", message: "x" } });
  assert.equal(job.cabinets[0].features.find((feature) => feature.featureId === "FdrawerA00000000_4").status, "ERROR");
  assert.equal(job.cabinets[1].overrides.groups.length, 0, "cabinet type is identity, not a style");
});

test("Onshape SELECTION messages give the picked vertex; an empty one clears it", () => {
  const picked = extractSelection({ messageName: "SELECTION", selections: [{ selectionType: "ENTITY", selectionId: "JHO", entityType: "VERTEX" }] });
  assert.deepEqual(picked, { id: "JHO", entityType: "VERTEX", messageName: "SELECTION" });
  assert.equal(extractSelection({ messageName: "SELECTION", selections: [] }), "cleared");
  assert.equal(extractSelection({ messageName: "requestSelection", status: "PENDING", selections: [] }), null);
});

test("namespaces parse both forms", () => {
  assert.deepEqual(parseNs(LOCAL_CASE), { kind: "local", elementId: CASE_EL, microversionId: CASE_MV });
  assert.equal(parseNs(externalNs(TOOLS_DOC, VERSION, CASE_EL, CASE_MV)).kind, "external");
  assert.equal(localNs(CASE_EL, CASE_MV), LOCAL_CASE);
});
