import test from "node:test";
import assert from "node:assert/strict";
import { retargetNs, retargetPlan } from "../supabase/functions/_shared/tools-version.mjs";

const TOOLS = "b6e7aa5deac080bf6c6f7868";
const OLD = "942bc679af59fa9d5ce9e7a3";
const NEW = "52a7912390c449560bc8c1f5";
const CASE = "2683a63ca8d4d487160b73ae";
const OTHER_DOC = "aaaaaaaaaaaaaaaaaaaaaaaa";
const ns = (doc, v, e, m) => `d${doc}::v${v}::e${e}::m${m}`;
const latest = { id: NEW, name: "Round 36", elements: new Map([[CASE, "111111111111111111111111"]]) };

test("only tools references move to the newest version", () => {
  assert.equal(retargetNs(ns(TOOLS, OLD, CASE, "000000000000000000000000"), TOOLS, latest), ns(TOOLS, NEW, CASE, "111111111111111111111111"));
  const other = ns(OTHER_DOC, OLD, CASE, "000000000000000000000000");
  assert.equal(retargetNs(other, TOOLS, latest), other, "another document is left alone");
  assert.equal(retargetNs("", TOOLS, latest), "");
  assert.equal(retargetNs(`e${CASE}::m000000000000000000000000`, TOOLS, latest), `e${CASE}::m000000000000000000000000`, "local refs stay");
  assert.equal(retargetNs(ns(TOOLS, OLD, "cccccccccccccccccccccccc", "000000000000000000000000"), TOOLS, latest), null, "studio not in newest");
});

test("plan rewrites the feature and its enum parameters, skips ones already newest", () => {
  const old = ns(TOOLS, OLD, CASE, "000000000000000000000000");
  const features = [
    { featureId: "F1", namespace: old, parameters: [{ btType: "BTMParameterEnum-145", namespace: old, value: "X" }, { btType: "BTMParameterEnum-145", namespace: "", value: "Y" }] },
    { featureId: "F2", namespace: ns(TOOLS, NEW, CASE, "111111111111111111111111") },
    { featureId: "F3", namespace: "" },
    { featureId: "F4", namespace: ns(OTHER_DOC, OLD, CASE, "000000000000000000000000") },
  ];
  const plan = retargetPlan(features, TOOLS, latest);
  assert.deepEqual(plan.map((row) => row.feature.featureId), ["F1"]);
  assert.equal(plan[0].updated.namespace, ns(TOOLS, NEW, CASE, "111111111111111111111111"));
  assert.equal(plan[0].updated.parameters[0].namespace, ns(TOOLS, NEW, CASE, "111111111111111111111111"));
  assert.equal(plan[0].updated.parameters[1].namespace, "");
  assert.deepEqual(plan[0].fromVersions, [OLD]);
  assert.equal(features[0].namespace, old, "original untouched");
});
