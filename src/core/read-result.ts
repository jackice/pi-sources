import { isPlainRecord } from "./guards.js";

export interface ReadResultShape {
  readonly toolName?: unknown;
  readonly isError?: unknown;
  readonly content?: unknown;
}

export function readResultHasContent(result: Pick<ReadResultShape, "isError" | "content">): boolean {
  if (result.isError !== undefined && result.isError !== false) return false;
  if (!Array.isArray(result.content) || result.content.length === 0) return false;
  return result.content.some((block) => isPlainRecord(block) && (
    (block.type === "text" && typeof block.text === "string") ||
    (block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string")
  ));
}

export function isSuccessfulReadResult(result: ReadResultShape): boolean {
  return result.toolName === "read" && readResultHasContent(result);
}
