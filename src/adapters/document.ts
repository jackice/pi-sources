import { pathToFileURL } from "node:url";

import type { SourceObservationV1 } from "../core/types.js";
import type { ReadBinding } from "../pi/read-binding.js";

export interface DocumentReadInput {
  offset?: unknown;
  limit?: unknown;
}

/** 只使用成功读取明确提供的 offset/limit；不把请求路径当成已验证目标。 */
export function documentObservation(
  binding: ReadBinding,
  input: DocumentReadInput,
): SourceObservationV1 {
  const offset = typeof input.offset === "number" && Number.isInteger(input.offset) && input.offset > 0 ? input.offset : undefined;
  const limit = typeof input.limit === "number" && Number.isInteger(input.limit) && input.limit > 0 ? input.limit : undefined;
  const locator = offset === undefined ? undefined : limit === undefined ? `line:${offset}` : `line:${offset}-${offset + limit - 1}`;
  return {
    kind: "document",
    uri: pathToFileURL(binding.absolutePath).href,
    evidence: "accessed",
    adapter: "document",
    ...(locator === undefined ? {} : { locator }),
  };
}
