/** Plain sentences for the shop. No status codes. */

export function onshapeSaid(error) {
  const text = String(error?.message || error || "").trim();
  const stripped = text.replace(/^Onshape returned \d+:\s*/i, "").trim();
  return stripped || "it did not say why";
}

export const say = {
  coreMismatch:
    "The preset maker on this panel is not the shop copy yet, so nothing was written. Sync the Preset Maker core, then try again.",
  problem(notes) {
    const lines = (notes || []).filter((note) => String(note).startsWith("PROBLEM"));
    const words = lines.length ? lines.join(" ") : "The preset maker reported a problem.";
    return `${words} Nothing was written.`;
  },
  missingTool(name) {
    return `The tools document has no tab named "${name}". Nothing was written.`;
  },
  writeFailed(error) {
    return `The preset tab didn't take the code (Onshape said: ${onshapeSaid(error)}). Nothing changed.`;
  },
  unpublished: "Saved, but not published yet. Press Publish.",
  notReady: "This preset is not ready to insert yet.",
  needsPublish: "Saved, but not published yet. Press Publish.",
  badValue(problems) {
    const text = (problems || []).filter(Boolean).join(" ");
    return text || "One of the values cannot be used. Nothing was inserted.";
  },
  inserted: "The cabinet is in.",
  insertedWarning: "The cabinet went in with a warning, press Why?",
  insertedRed: "The cabinet went in red. Press Why? (1 call), or delete it.",
  whyFailed(error) {
    return `Why could not be read (Onshape said: ${onshapeSaid(error)}).`;
  },
  openPartStudio: "Open a Part Studio workspace before inserting.",
  versionTab: "This tab is a version. Versions cannot be edited. Switch to a workspace.",
  badPoint: "The picked point id was not understood. Pick the point again.",
  noPreset: "That preset is not in the library.",
  saveList: "You can browse and insert. Saving presets is limited to people on the shop list.",
  sourceStudio: "Open the Part Studio you want to save from.",
  noCabinets: "No Cabinet Shape was found in this Part Studio.",
  duplicateInsert: "That insert already ran. Refresh the Part Studio to see it.",
};
