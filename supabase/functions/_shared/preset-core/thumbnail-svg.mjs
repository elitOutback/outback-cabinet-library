/**
 * Small SVG from sketch entities already in the features JSON.
 * Top (plan) sketch in the back, side profile as a second stroke.
 * Never calls Onshape.
 */

function sketchOf(features, pattern) {
  return (features || []).find((feature) => {
    const type = String(feature?.featureType || feature?.type || "");
    if (type !== "newSketch" && !/sketch/i.test(type) && !feature?.entities) return false;
    return pattern.test(String(feature.name || ""));
  });
}

function entitiesOf(feature) {
  if (!feature) return [];
  return feature.entities || feature.sketchEntities || [];
}

function point(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function segments(entities) {
  const lines = [];
  for (const entity of entities) {
    const geometry = entity.geometry || {};
    const start = entity.startPoint || entity.start;
    const end = entity.endPoint || entity.end;
    if (start && end && (start.x != null || end.x != null)) {
      lines.push({ x1: point(start.x), y1: point(start.y), x2: point(end.x), y2: point(end.y) });
      continue;
    }
    if (entity.x1 != null || entity.y1 != null) {
      lines.push({ x1: point(entity.x1), y1: point(entity.y1), x2: point(entity.x2), y2: point(entity.y2) });
      continue;
    }
    const center = entity.center || { x: entity.xCenter ?? geometry.xCenter, y: entity.yCenter ?? geometry.yCenter };
    const radius = Number(entity.radius ?? geometry.radius);
    if (Number.isFinite(radius) && (center.x != null || center.y != null)) {
      const cx = point(center.x);
      const cy = point(center.y);
      lines.push({ x1: cx - radius, y1: cy, x2: cx + radius, y2: cy });
      lines.push({ x1: cx, y1: cy - radius, x2: cx, y2: cy + radius });
    }
  }
  return lines;
}

function escapeText(value) {
  return String(value || "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}

export function thumbnailSvg(features, { name = "" } = {}) {
  const list = features || [];
  const plan = sketchOf(list, /plan|top|floor/i) || list.find((feature) => feature?.featureType === "newSketch" || feature?.entities);
  const side = sketchOf(list, /side|profile|elev/i);
  const lines = [
    ...segments(entitiesOf(plan)).map((line) => ({ ...line, kind: "plan" })),
    ...segments(entitiesOf(side)).map((line) => ({ ...line, kind: "side" })),
  ];
  const label = escapeText(name || plan?.name || "Cabinet");
  if (!lines.length) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100" role="img"><rect x="28" y="18" width="104" height="64" fill="none" stroke="#8d4316" stroke-width="2"/><text x="80" y="54" text-anchor="middle" font-size="11" fill="#5f574c">${label}</text></svg>`;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const line of lines) {
    minX = Math.min(minX, line.x1, line.x2);
    minY = Math.min(minY, line.y1, line.y2);
    maxX = Math.max(maxX, line.x1, line.x2);
    maxY = Math.max(maxY, line.y1, line.y2);
  }
  const width = Math.max(maxX - minX, 1);
  const height = Math.max(maxY - minY, 1);
  const pad = Math.max(width, height) * 0.08;
  const view = `${minX - pad} ${-(maxY + pad)} ${width + pad * 2} ${height + pad * 2}`;
  const paths = lines.map((line) => {
    const stroke = line.kind === "side" ? "#1d6a43" : "#8d4316";
    return `<line x1="${line.x1}" y1="${-line.y1}" x2="${line.x2}" y2="${-line.y2}" stroke="${stroke}" stroke-width="${Math.max(width, height) / 80}" fill="none"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}" role="img">${paths.join("")}</svg>`;
}
