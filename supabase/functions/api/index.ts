import { handleRequest } from "../_shared/server.mjs";

Deno.serve((request: Request) =>
  handleRequest(request, {
    env: (name: string) => Deno.env.get(name),
    fetch: globalThis.fetch.bind(globalThis),
  }),
);
