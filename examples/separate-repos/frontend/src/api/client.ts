import createClient from "openapi-fetch";
import type { paths } from "./schema";

/** Typed API client generated from the OpenAPI spec (see `pnpm gen:types`). */
export const client = createClient<paths>({
  baseUrl: "http://localhost:3000",
  // Resolve fetch at call time so tests can stub it.
  fetch: (request) => globalThis.fetch(request),
});
