/** Query parameters Onshape puts on the element right panel iframe. */

export function readContext() {
  const params = new URLSearchParams(location.search);
  const server = params.get("server") || "";
  const workspaceOrVersion = params.get("workspaceOrVersion") || (params.get("versionId") ? "v" : "w");
  const workspaceId = params.get("workspaceOrVersionId") || params.get("workspaceId") || params.get("versionId") || "";
  return {
    documentId: params.get("documentId") || "",
    workspaceOrVersion,
    workspaceId,
    elementId: params.get("elementId") || "",
    server,
    companyId: params.get("companyId") || "",
    userId: params.get("userId") || "",
    insideOnshape: Boolean(params.get("documentId") && server),
  };
}

export function connectOnshape(ctx, onMessage) {
  let serverOrigin = "";
  try {
    serverOrigin = ctx.server ? new URL(ctx.server).origin : "";
  } catch {
    serverOrigin = "";
  }

  function post(message) {
    if (!serverOrigin || !ctx.documentId || !ctx.workspaceId || !ctx.elementId) return;
    parent.postMessage({
      documentId: ctx.documentId,
      workspaceId: ctx.workspaceId,
      elementId: ctx.elementId,
      ...message,
    }, serverOrigin);
  }

  function onWindowMessage(event) {
    if (!serverOrigin || event.origin !== serverOrigin) return;
    if (!event.data || typeof event.data !== "object") return;
    onMessage(event.data);
  }

  window.addEventListener("message", onWindowMessage);
  post({ messageName: "applicationInit" });
  const timer = window.setInterval(() => post({ messageName: "keepAlive" }), 45000);

  return {
    post,
    requestVertex(types = ["VERTEX"]) {
      const messageId = `pick-${Date.now()}`;
      post({
        messageName: "requestSelection",
        messageId,
        entityTypeSpecifier: types,
        requiredSelectionCount: 1,
      });
      return messageId;
    },
    stopRequest(messageId) {
      if (messageId) post({ messageName: "stopRequest", messageId });
    },
    showBubble(message) {
      post({ messageName: "showMessageBubble", message });
    },
    dispose() {
      window.removeEventListener("message", onWindowMessage);
      window.clearInterval(timer);
    },
  };
}
