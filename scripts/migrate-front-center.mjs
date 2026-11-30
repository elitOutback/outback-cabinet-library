/**
 * One-time library cleanup (Eli, 2026-11-30: "strip them", "do the front center for MC").
 *
 * For every cabinet in every Part Studio of the document:
 *  1. Floor plan sketches that sit on their own plain Origin mate connector (the one
 *     older inserts and saves put in the sketch, at the cabinet's back left corner) are
 *     put back on the Top plane. Same spot, nothing moves; the connector is gone.
 *  2. A top-level mate connector named exactly "Back left corner" is deleted, if any.
 *  3. A "Front center" mate connector is added (midpoint of the front edge, Z up).
 * Connectors Eli named himself (Center-Center, Front Left Corner, ...) are kept.
 *
 * Dry run unless --apply. The real CABINET LIBRARY also needs --confirm-library.
 * Save a named version of the document first. Do not point this at a job document.
 *
 * Auth: ONSHAPE_ACCESS_KEY + ONSHAPE_SECRET_KEY (API keys), or ONSHAPE_ACCESS_TOKEN (OAuth).
 * ONSHAPE_CALL_LOG=<file> appends one line per Onshape call.
 *
 *   node scripts/migrate-front-center.mjs --document b6e7aa5deac080bf6c6f7868 [--element <tab id>]
 *   node scripts/migrate-front-center.mjs --document ffb2d7d79c6f1acfbfdcffac --confirm-library --apply
 */
import fs from "node:fs";
import { groupCabinets, isSketchFeature } from "../supabase/functions/_shared/cabinet-graph.mjs";
import { frontCenterConnector, isBuiltInBackLeftConnector } from "../supabase/functions/_shared/connectors.mjs";
import { featureCall } from "../supabase/functions/_shared/feature-copy.mjs";
import { moveSketchToTopPlane, plainOriginMate } from "../supabase/functions/_shared/sketch-placement.mjs";

const LIBRARY_ID = "ffb2d7d79c6f1acfbfdcffac";

/** What to change in one Part Studio's feature list. Pure, so it is unit-tested. */
export function migrationEdits(features) {
  const edits = [];
  const seenSketches = new Set();
  for (const cabinet of groupCabinets(features).cabinets) {
    const sketches = cabinet.features.filter((feature) => isSketchFeature(feature) && plainOriginMate(feature) && !seenSketches.has(feature.featureId));
    for (const sketch of sketches) seenSketches.add(sketch.featureId);
    const remove = cabinet.features.filter(isBuiltInBackLeftConnector).map((feature) => feature.featureId);
    const made = frontCenterConnector({ features: cabinet.features.filter((feature) => !isBuiltInBackLeftConnector(feature)) });
    if (!sketches.length && !remove.length && !made.feature) continue;
    edits.push({
      cabinet: cabinet.name || cabinet.id,
      toTopPlane: sketches.map((sketch) => ({ featureId: sketch.featureId, name: sketch.name, feature: moveSketchToTopPlane(sketch) })),
      remove,
      add: made.feature || null,
      warning: made.warning || null,
    });
  }
  return edits;
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : "";
  };
  const documentId = arg("--document");
  const onlyElement = arg("--element");
  const apply = args.includes("--apply");
  if (!/^[0-9a-f]{24}$/i.test(documentId || "")) throw new Error("Pass --document <24-character Onshape document id>.");
  if (documentId === LIBRARY_ID && !args.includes("--confirm-library")) throw new Error("That is the live CABINET LIBRARY. Pass --confirm-library to edit it.");
  const { ONSHAPE_ACCESS_KEY: key, ONSHAPE_SECRET_KEY: secret, ONSHAPE_ACCESS_TOKEN: token, ONSHAPE_CALL_LOG: log } = process.env;
  const authorization = key && secret ? `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}` : token ? `Bearer ${token}` : null;
  if (!authorization) throw new Error("Set ONSHAPE_ACCESS_KEY and ONSHAPE_SECRET_KEY (or ONSHAPE_ACCESS_TOKEN). Nothing was changed.");
  let calls = 0;
  const call = async (method, path, body) => {
    const response = await fetch(`https://cad.onshape.com/api/v10${path}`, {
      method,
      headers: { authorization, accept: "application/json;charset=UTF-8; qs=0.09", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    calls += 1;
    if (log) fs.appendFileSync(log, `${new Date().toISOString().slice(0, 19).replace("T", "_")} ${method} ${path.slice(0, 160)} http=${response.status} ${response.status < 400 ? "COUNTED" : "free"} [migrate]\n`);
    const text = await response.text();
    const payload = text ? JSON.parse(text) : null;
    if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${payload?.message || text.slice(0, 200)}`);
    return payload;
  };
  const workspaces = await call("GET", `/documents/d/${documentId}/workspaces`);
  const workspaceId = (workspaces.find((row) => row.name === "Main") || workspaces[0])?.id;
  const elements = await call("GET", `/documents/d/${documentId}/w/${workspaceId}/elements?elementType=PARTSTUDIO`);
  let cabinets = 0;
  const problems = [];
  for (const element of elements) {
    if (onlyElement && element.id !== onlyElement) continue;
    const base = `/partstudios/d/${documentId}/w/${workspaceId}/e/${element.id}`;
    const list = await call("GET", `${base}/features?rollbackBarIndex=-1&noSketchGeometry=false`);
    const edits = migrationEdits(list.features || []);
    for (const edit of edits) {
      cabinets += 1;
      console.log(`${apply ? "APPLY" : "DRY"} ${element.name} / ${edit.cabinet}: sketch to Top plane ${edit.toTopPlane.map((row) => row.name).join(", ") || "none"}; remove ${edit.remove.join(", ") || "none"}; add ${edit.add?.name || "none"}${edit.warning ? ` (${edit.warning})` : ""}`);
      if (!apply) continue;
      for (const row of edit.toTopPlane) {
        const result = await call("POST", `${base}/features/featureid/${row.featureId}`, {
          btType: "BTFeatureDefinitionCall-1406",
          feature: row.feature,
          serializationVersion: list.serializationVersion,
        });
        const status = result?.featureState?.featureStatus;
        if (status === "ERROR") problems.push(`${element.name} / ${row.name}: ERROR after moving to Top plane`);
      }
      for (const featureId of edit.remove) await call("DELETE", `${base}/features/featureid/${featureId}`);
      if (edit.add) {
        const result = await call("POST", `${base}/features`, featureCall(edit.add));
        const status = result?.featureState?.featureStatus;
        if (status !== "OK") problems.push(`${element.name} / ${edit.cabinet}: Front center is ${status}`);
      }
    }
  }
  console.log(`${cabinets} cabinet(s). ${apply ? "Changes were sent." : "Dry run only. Pass --apply to change."} Onshape calls: ${calls}.`);
  for (const problem of problems) console.log(`PROBLEM ${problem}`);
  if (problems.length) process.exitCode = 2;
}

if (process.argv[1] && process.argv[1].endsWith("migrate-front-center.mjs")) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
