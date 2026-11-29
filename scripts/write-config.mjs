import { writeFileSync } from "node:fs";

const url = process.env.SUPABASE_URL || "";
const key = process.env.SUPABASE_ANON_KEY || "";
const channel = process.env.CHANNEL === "test" ? "test" : "live";

if (!url || !key) {
  console.error("SUPABASE_URL and SUPABASE_ANON_KEY are required to build the panel.");
  process.exit(1);
}

const file = `window.OUTBACK_CONFIG = ${JSON.stringify({
  supabaseUrl: url.replace(/\/$/, ""),
  supabaseAnonKey: key,
  channel,
  libraryDocumentId: "ffb2d7d79c6f1acfbfdcffac",
}, null, 2)};
`;

writeFileSync(new URL("../frontend/config.js", import.meta.url), file);
console.log(`Wrote frontend/config.js for the ${channel} panel.`);
