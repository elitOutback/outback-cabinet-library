import { api, setSessionToken } from "./api.js";

const app = document.querySelector("#app");
const params = new URLSearchParams(location.search);
const code = params.get("code");
const state = params.get("state");
const oauthError = params.get("error");

function say(text, bad = false) {
  app.innerHTML = "";
  const node = document.createElement("div");
  node.className = bad ? "error" : "note";
  node.textContent = text;
  app.append(node);
}

if (oauthError) {
  say("Onshape did not grant access. Close this window and try Sign in again.", true);
} else if (!code || !state) {
  say("This page is the Onshape sign-in return. Open the cabinet panel and click Sign in.", true);
} else {
  say("Finishing sign-in…");
  api.exchange(code, state).then((result) => {
    setSessionToken(result.sessionToken);
    if (window.opener) {
      window.opener.postMessage({ type: "outback-session", sessionToken: result.sessionToken }, location.origin);
    }
    say(`Signed in as ${result.user?.name || result.user?.email || "your Onshape user"}. You can close this window.`);
    window.setTimeout(() => window.close(), 600);
  }).catch((error) => {
    say(error.message, true);
  });
}
