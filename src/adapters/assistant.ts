import { fromMarkdown } from "mdast-util-from-markdown";
import type { Definition, Link, LinkReference, Nodes, PhrasingContent, Root } from "mdast";

import { normalizeHttpUri, sanitizeLocator, sanitizeTitle } from "../core/normalize.js";
import { LIMITS, type SourceObservationV1 } from "../core/types.js";

function textContent(nodes: readonly PhrasingContent[]): string {
  let text = "";
  for (const node of nodes) {
    if (node.type === "text") text += node.value;
    else if ("children" in node) text += textContent(node.children);
  }
  return text;
}

function definitionsOf(root: Root): ReadonlyMap<string, Definition> {
  const definitions = new Map<string, Definition>();
  const visit = (node: Nodes): void => {
    if (node.type === "definition") {
      // unist Node 无定义字段；type 判别后由 mdast 结构保证形状。
      const definition: Definition = node;
      if (!definitions.has(definition.identifier)) definitions.set(definition.identifier, definition);
    }
    if (!("children" in node)) return;
    for (const child of node.children) visit(child);
  };
  visit(root);
  return definitions;
}

const SKIPPED_NODE_TYPES: Readonly<Record<string, true>> = {
  code: true,
  inlineCode: true,
  html: true,
  image: true,
  imageReference: true,
};

export interface AssistantLinkOptions {
  maxLinks?: number;
  allowPrivateHosts?: boolean;
}

/**
 * 从已提交 assistant 正文的 text block 提取显式 Markdown 链接。
 * 不扫描代码块、行内代码、HTML、图片与 toolCall；裸 URL 不支持。
 */
export function extractAssistantLinks(
  content: unknown,
  options: AssistantLinkOptions = {},
): SourceObservationV1[] {
  if (!Array.isArray(content)) return [];
  const maxLinks = options.maxLinks ?? LIMITS.linksPerMessage;
  const observations: SourceObservationV1[] = [];
  const seen = new Set<string>();

  for (const block of content) {
    if (block === null || typeof block !== "object") continue;
    if (!("type" in block) || block.type !== "text") continue;
    if (!("text" in block) || typeof block.text !== "string") continue;
    const root = fromMarkdown(block.text);
    const definitions = definitionsOf(root);
    const visit = (node: Nodes): void => {
      if (SKIPPED_NODE_TYPES[node.type] === true) return;
      let url: string | undefined;
      let label = "";
      if (node.type === "link") {
        // type 判别后由 mdast 结构保证形状。
        const link: Link = node;
        url = link.url;
        label = textContent(link.children);
      } else if (node.type === "linkReference") {
        // type 判别后由 mdast 结构保证形状。
        const reference: LinkReference = node;
        const definition = definitions.get(reference.identifier);
        if (definition) {
          url = definition.url;
          label = textContent(reference.children);
        }
      }
      if (url !== undefined) {
        const normalized = normalizeHttpUri(url, {
          ...(options.allowPrivateHosts === undefined ? {} : { allowPrivateHosts: options.allowPrivateHosts }),
        });
        if (normalized.ok) {
          const title = sanitizeTitle(label);
          const locator = sanitizeLocator(normalized.locator);
          const key = `${normalized.uri}\u0000${locator ?? ""}`;
          if (!seen.has(key) && observations.length < maxLinks) {
            seen.add(key);
            observations.push({
              kind: normalized.kind,
              uri: normalized.uri,
              evidence: "cited",
              adapter: "assistant",
              ...(title === undefined ? {} : { title }),
              ...(locator === undefined ? {} : { locator }),
            });
          }
        }
      }
      if (!("children" in node)) return;
      for (const child of node.children) visit(child);
    };
    visit(root);
    if (observations.length >= maxLinks) break;
  }
  return observations;
}
