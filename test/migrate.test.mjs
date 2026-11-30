import assert from "node:assert/strict";
import test from "node:test";
import { migrationEdits } from "../scripts/migrate-front-center.mjs";
import { groupCabinets } from "../supabase/functions/_shared/cabinet-graph.mjs";
import { ORIGIN_VERTEX_QUERY, mateConnectorPlaneQuery, mateConnectorSubFeature, plainOriginMate, sketchPlacement } from "../supabase/functions/_shared/sketch-placement.mjs";
import { jobFeatures } from "./fixtures.mjs";

function withOriginMate(features) {
  const copy = structuredClone(features);
  const cabinet = groupCabinets(copy).cabinets[0];
  const sketch = copy.find((feature) => feature.featureId === cabinet.baseSketchIds[0]);
  sketch.subFeatures = [mateConnectorSubFeature("FmcOrigin", { btType: "BTMIndividualQuery-138", queryString: ORIGIN_VERTEX_QUERY })];
  const plane = sketch.parameters.find((item) => item.parameterId === "sketchPlane");
  plane.queries = [mateConnectorPlaneQuery("FmcOrigin")];
  return { copy, sketchId: sketch.featureId };
}

test("migration puts a plain Origin-connector sketch on the Top plane and adds Front center", () => {
  const { copy, sketchId } = withOriginMate(jobFeatures());
  assert.equal(plainOriginMate(copy.find((feature) => feature.featureId === sketchId)), true);
  const edits = migrationEdits(copy);
  assert.ok(edits.length >= 1);
  const edit = edits[0];
  assert.deepEqual(edit.toTopPlane.map((row) => row.featureId), [sketchId]);
  const moved = edit.toTopPlane[0].feature;
  assert.equal(moved.subFeatures.length, 0);
  assert.equal(sketchPlacement(moved).kind === "mate", false);
  assert.match(JSON.stringify(moved), /TopplaneOp/);
  assert.equal(edit.add?.name, "Front center");
});

test("migration leaves a cabinet alone when it is already clean", () => {
  const { copy } = withOriginMate(jobFeatures());
  const first = migrationEdits(copy)[0];
  const clean = copy.map((feature) => first.toTopPlane.find((row) => row.featureId === feature.featureId)?.feature || feature);
  clean.push({ ...first.add, featureId: "FfrontCenter" });
  const again = migrationEdits(clean).find((edit) => edit.cabinet === first.cabinet);
  assert.equal(again, undefined);
});

test("Front center turn comes from the checked frame (live numbers, 2026-11-30)", async () => {
  const { frontCenterFix, withFrontTurn, frontTurnOf, namedConnectorFeature } = await import("../supabase/functions/_shared/connectors.mjs");
  const make = (secondaryAxisType, rotation) => namedConnectorFeature({ name: "Front center", sketchFeatureId: "Fs", edgeId: "e1", inference: "MID_POINT", rootFeatureId: "Fr", turn: { secondaryAxisType, rotationType: "ABOUT_Y", rotation } });
  // Kitchen Base: edge runs -X, front faces -Y; +Y/90 came out X right, Z up.
  assert.equal(frontCenterFix(make("PLUS_Y", "90 deg"), [[1, 0, 0], [0, 0, 1], [0, 0, 1], [-1, 0, 0], false]), null);
  // Medicine Cabinet: edge runs +X, front faces -Y; -Y/-90 came out Z down. +Y/-90 is right.
  const fix = frontCenterFix(make("MINUS_Y", "-90 deg"), [[1, 0, 0], [0, 0, -1], [0, 0, 1], [1, 0, 0], true]);
  assert.deepEqual(fix.turn, { secondaryAxisType: "PLUS_Y", rotationType: "ABOUT_Y", rotation: "-90 deg" });
  assert.equal(frontTurnOf(withFrontTurn(make("MINUS_Y", "-90 deg"), fix.turn)).rotation, "-90 deg");
  // A connector Eli made by hand is left alone.
  assert.ok(frontCenterFix(namedConnectorFeature({ name: "Front center", sketchFeatureId: "Fs", edgeId: "e1" }), [[1, 0, 0], [0, 0, 1], [0, 0, 1], [1, 0, 0], true]).warning);
});
