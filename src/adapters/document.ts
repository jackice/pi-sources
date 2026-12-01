import { pathToFileURL } from "node:url";

import type { SourceObservationV1 } from "../core/types.js";
import type { ReadBinding } from "../pi/read-binding.js";

/**
 * 只使用成功读取能证明的目标。Pi 的 read 结果不暴露实际行范围，
 * 因此不根据请求的 offset/limit 反推行 locator。
 */
export function documentObservation(binding: ReadBinding): SourceObservationV1 {
  return {
    kind: "document",
    uri: pathToFileURL(binding.absolutePath).href,
    evidence: "accessed",
    adapter: "document",
  };
}
