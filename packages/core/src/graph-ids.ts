import type { Change } from "./model.js";
import { UNMAPPED_CHANGE_ID } from "./model.js";

/** Graph node id of the endpoint a change belongs to, e.g. "endpoint:GET /products/{id}". */
export function endpointNodeId(change: Pick<Change, "method" | "path"> | undefined): string {
  if (!change || !change.path) return `endpoint:${UNMAPPED_CHANGE_ID}`;
  return `endpoint:${change.method} ${change.path}`;
}

/** Graph node id of a consumer file, e.g. "file:web:src/services/CartService.ts". */
export function fileNodeId(consumer: string, file: string): string {
  return `file:${consumer}:${file}`;
}
