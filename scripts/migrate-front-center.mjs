/**
 * One-time: remove the built-in "Back left corner" mate connector from each
 * cabinet and add one "Front center" connector.
 *
 * Dry-run unless --apply is passed. Refuses the real CABINET LIBRARY document
 * unless --confirm-library is also passed. Test doc b6e7aa5deac080bf6c6f7868
 * is safe. Do not point this at a job document.
 *
 *   ONSHAPE_ACCESS_TOKEN=... node scripts/migrate-front-center.mjs --document b6e7aa5deac080bf6c6f7868
 *   ONSHAPE_ACCESS_TOKEN=... node scripts/migrate-front-center.mjs --document ffb2d7d79c6f1acfbfdcffac --confirm-library --apply
 */
import { groupCabinets } from "../supabase/functions/_shared/cabinet-graph.mjs";
import { frontCenterConnector, isBuiltInBackLeftConnector } from "../supabase/functions/_shared/connectors.mjs";

const LIBRARY_ID = "ffb2d7d79c6f1acfbfdcffac";
const args = process.argv.slice(2);
const documentId = arg("--document");
const apply = args.includes("--apply");
const confirmLibrary = args.includes("--confirm-library");

function arg(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : "";
}

if (!/^[0-9a-f]{24}$/i.test(documentId || "")) {
  console.error("Pass --document <24-character Onshape document id>.");
  process.exit(1);
}
if (documentId === LIBRARY_ID && !confirmLibrary) {
  console.error("That is the live CABINET LIBRARY. Pass --confirm-library to edit it.");
  process.exit(1);
}

export function migrationEdits(features) {
  const edits = [];
  for (const cabinet of groupCabinets(features).cabinets) {
    const remove = cabinet.features.filter(isBuiltInBackLeftConnector).map((feature) => feature.featureId);
    const made = frontCenterConnector({ features: cabinet.features.filter((feature) => !isBuiltInBackLeftConnector(feature)) });
    if (!remove.length && !made.feature) continue;
    edits.push({ cabinet: cabinet.name || cabinet.id, remove, add: made.feature?.name || null, warning: made.warning || null });
  }
  return edits;
}

async function main() {
  const token = process.env.ONSHAPE_ACCESS_TOKEN;
  if (!token) {
    console.error("Set ONSHAPE_ACCESS_TOKEN. Nothing was changed.");
    process.exit(1);
  }
  const origin = "https://cad.onshape.com";
  const version = "v10";
  const get = (path) => fetch(`${origin}/api/${version}${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } }).then(async (response) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || response.statusText);
    return body;
  });
  const workspaces = await get(`/documents/d/${documentId}/workspaces`);
  const workspaceId = (Array.isArray(workspaces) ? workspaces : []).find((row) => row.name === "Main")?.id || workspaces?.[0]?.id;
  const elements = await get(`/documents/d/${documentId}/w/${workspaceId}/elements`);
  let cabinets = 0;
  for (const element of elements) {
    if (String(element.elementType || element.type).toUpperCase() !== "PARTSTUDIO") continue;
    const features = await get(`/partstudios/d/${documentId}/w/${workspaceId}/e/${element.id}/features?rollbackBarIndex=-1&noSketchGeometry=false`);
    const edits = migrationEdits(features.features || []);
    for (const edit of edits) {
      cabinets += 1;
      console.log(`${apply ? "APPLY" : "DRY"} ${element.name} / ${edit.cabinet}: remove ${edit.remove.join(", ") || "none"}; add ${edit.add || "none"}${edit.warning ? ` (${edit.warning})` : ""}`);
      if (!apply) continue;
      for (const featureId of edit.remove) {
        await fetch(`${origin}/api/${version}/partstudios/d/${documentId}/w/${workspaceId}/e/${element.id}/features/featureid/${featureId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${token}` },
        });
      }
    }
  }
  console.log(`${cabinets} cabinet(s). ${apply ? "Deletes were sent." : "Dry run only. Pass --apply to delete."}`);
}

if (process.argv[1] && process.argv[1].endsWith("migrate-front-center.mjs")) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
