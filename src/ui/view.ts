import { BORDERS, displayWidth, fitLine, sanitizeText, truncate } from "@jackice/pi-ui";

import type { SourceRecord, SourcesState } from "../core/types.js";
import type { ActionResult } from "./actions.js";

export type SourceFilter = "all" | "attached" | "accessed" | "cited" | "discovered";

export const FILTERS: readonly SourceFilter[] = ["all", "attached", "accessed", "cited", "discovered"];

const FILTER_LABELS: Readonly<Record<SourceFilter, string>> = {
  all: "All",
  attached: "Attached",
  accessed: "Accessed",
  cited: "Linked",
  discovered: "Discovered",
};

const KIND_LABELS: Readonly<Record<string, string>> = {
  web: "Web",
  github: "GitHub",
  document: "Docs",
  mcp: "MCP",
  memory: "Memory",
  image: "▧ Image",
  video: "▶ Video",
};

export function filterSources(
  records: readonly SourceRecord[],
  filter: SourceFilter,
  query: string,
): readonly SourceRecord[] {
  const needle = query.trim().toLowerCase();
  return records.filter((record) => {
    if (filter !== "all" && !record.evidence.has(filter)) return false;
    if (needle.length === 0) return true;
    return (
      record.uri.toLowerCase().includes(needle) ||
      record.kind.toLowerCase().includes(needle) ||
      (record.title?.toLowerCase().includes(needle) ?? false)
    );
  });
}

/** 行内只显示简短标签；完整 URI 保留在详情与复制/打开动作中。 */
export function sourceLabel(record: SourceRecord): string {
  if (record.title !== undefined) return record.title;
  try {
    const url = new URL(record.uri);
    if (url.protocol === "file:") {
      const name = decodeURIComponent(url.pathname).split("/").filter(Boolean).at(-1);
      return name ?? record.uri;
    }
    if (record.kind === "github") return url.pathname.replace(/^\//, "") || url.hostname;
    return `${url.hostname}${url.pathname}`;
  } catch {
    return record.uri;
  }
}

export function primaryStatus(record: SourceRecord): string {
  if (record.evidence.has("accessed")) return "Accessed";
  if (record.evidence.has("cited")) return "Linked";
  if (record.evidence.has("attached")) return "Attached";
  return "Discovered";
}

function evidenceSummary(record: SourceRecord): string {
  const parts: string[] = [];
  if (record.evidence.has("attached")) parts.push("attached");
  if (record.evidence.has("accessed")) parts.push("accessed");
  if (record.evidence.has("cited")) parts.push("linked");
  if (record.evidence.has("discovered")) parts.push("discovered");
  return parts.join("+");
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.trunc(bytes))} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function frame(width: number, left: string, right: string): string {
  const cornerLeft = BORDERS.rounded.topLeft;
  const cornerRight = BORDERS.rounded.topRight;
  const middle = `${BORDERS.rounded.horizontal}`;
  const leftText = truncate(`${cornerLeft}${middle} ${left} `, width);
  const rightText = truncate(` ${right} ${middle}${cornerRight}`, width);
  const fill = Math.max(0, width - displayWidth(leftText) - displayWidth(rightText));
  return fitLine(`${leftText}${middle.repeat(fill)}${rightText}`, width);
}

function innerLine(text: string, width: number): string {
  const side = BORDERS.rounded.vertical;
  const inner = Math.max(0, width - 2);
  const singleLine = text.replace(/[\r\n\u2028\u2029]+/g, " ");
  return fitLine(`${side}${fitLine(singleLine, inner)}${side}`, width);
}

export interface PanelOptions {
  readonly records: readonly SourceRecord[];
  readonly state: SourcesState;
  readonly width: number;
  readonly filter: SourceFilter;
  readonly query: string;
  readonly selected: number;
  readonly page: number;
  readonly pageSize?: number;
  readonly paint?: (text: string) => string;
  readonly status?: string;
}

export function renderPanel(options: PanelOptions): string[] {
  const { width } = options;
  if (width < 4) return [];
  const paint = options.paint ?? ((text: string) => text);
  const pageSize = options.pageSize ?? 12;
  const total = options.state.records.size;
  const lines: string[] = [];
  lines.push(frame(width, "Session Sources", String(total)));

  const filterBar = FILTERS.map((filter) =>
    filter === options.filter ? `[${FILTER_LABELS[filter]}]` : FILTER_LABELS[filter],
  ).join("  ");
  lines.push(innerLine(paint(sanitizeText(filterBar)), width));
  lines.push(innerLine(sanitizeText(`Search: ${options.query}`), width));

  const visible = options.records.slice(options.page * pageSize, options.page * pageSize + pageSize);
  if (options.records.length === 0) {
    lines.push(innerLine(sanitizeText(total === 0 ? "No sources yet." : "No matches."), width));
  }
  const showKind = width >= 40;
  for (let index = 0; index < visible.length; index += 1) {
    const record = visible[index];
    if (!record) continue;
    const absolute = options.page * pageSize + index;
    const marker = absolute === options.selected ? "›" : " ";
    const kind = showKind ? `${KIND_LABELS[record.kind] ?? record.kind}`.padEnd(7) : "";
    const title = sourceLabel(record);
    const status = primaryStatus(record);
    const statusWidth = width >= 20 ? status.length + 1 : 0;
    const titleWidth = Math.max(4, width - 2 - 2 - kind.length - statusWidth);
    const titleCell = fitLine(truncate(sanitizeText(title), titleWidth), titleWidth);
    const statusCell = width >= 20 ? ` ${status}` : "";
    const row = `${marker} ${kind}${titleCell}${statusCell}`;
    lines.push(innerLine(paint(row), width));
  }

  const selected = options.records[options.selected];
  lines.push(innerLine("", width));
  if (selected) {
    const media = selected.kind === "image" || selected.kind === "video";
    lines.push(innerLine(sanitizeText(`${media ? "Ref" : "URL"}: ${selected.uri}`), width));
    if (selected.localAttachment) {
      const local = selected.localAttachment;
      lines.push(innerLine(sanitizeText(`Type: Local attachment · ${formatBytes(local.bytes)} · ${local.lines} lines`), width));
      lines.push(innerLine(sanitizeText(`Evidence: ${evidenceSummary(selected)}`), width));
    } else if (media) {
      const nameLine = [
        `Name: ${sourceLabel(selected)}`,
        `Type: ${KIND_LABELS[selected.kind] ?? selected.kind}`,
        `Evidence: ${evidenceSummary(selected)}`,
        `Observations: ${selected.observationCount}`,
      ].join("  ");
      lines.push(innerLine(sanitizeText(nameLine), width));
      const geometryLine = [
        ...(selected.width !== undefined && selected.height !== undefined
          ? [`Size: ${selected.width}×${selected.height}`]
          : []),
        ...(selected.mimeType === undefined ? [] : [`MIME: ${selected.mimeType}`]),
        ...(selected.durationSeconds === undefined ? [] : [`Duration: ${selected.durationSeconds}s`]),
        ...(selected.frameCount === undefined ? [] : [`Frames: ${selected.frameCount}`]),
        ...(selected.anonymous === true ? ["Anonymous"] : []),
      ].join("  ");
      if (geometryLine.length > 0) lines.push(innerLine(sanitizeText(geometryLine), width));
      if (selected.revision !== undefined) {
        lines.push(innerLine(sanitizeText(`Revision: ${selected.revision}`), width));
      }
    } else if (width >= 60) {
      const details = [
        `Kind: ${KIND_LABELS[selected.kind] ?? selected.kind}`,
        `Evidence: ${evidenceSummary(selected)}`,
        `Observations: ${selected.observationCount}`,
        ...(selected.revision === undefined ? [] : [`Revision: ${selected.revision}`]),
        ...(selected.locators.length === 0 ? [] : [`Locator: ${selected.locators.join(", ")}`]),
      ].join("  ");
      lines.push(innerLine(sanitizeText(details), width));
    }
  }
  if (options.status !== undefined && options.status.length > 0) {
    lines.push(innerLine(sanitizeText(options.status), width));
  }
  if (options.state.skippedObservations > 0 || options.state.omittedObservations > 0) {
    lines.push(
      innerLine(
        sanitizeText(
          `Limit reached: ${options.state.skippedObservations} skipped, ${options.state.omittedObservations} omitted`,
        ),
        width,
      ),
    );
  }
  lines.push(innerLine(sanitizeText("↑↓ select · Tab filter · / search · Enter open · y copy · Esc close"), width));
  lines.push(
    fitLine(
      `${BORDERS.rounded.bottomLeft}${BORDERS.rounded.horizontal.repeat(Math.max(0, width - 2))}${BORDERS.rounded.bottomRight}`,
      width,
    ),
  );
  return lines;
}

export interface SourcesPanelHandlers {
  onOpen(record: SourceRecord): Promise<ActionResult>;
  onCopy(record: SourceRecord): Promise<ActionResult>;
}

export class SourcesPanel {
  private readonly state: SourcesState;
  private readonly records: readonly SourceRecord[];
  private filterIndex = 0;
  private query = "";
  private searchMode = false;
  private selected = 0;
  private page = 0;
  private readonly pageSize: number;
  private cachedWidth = -1;
  private cachedVersion = -1;
  private cachedLines: string[] = [];
  private version = 0;
  private readonly paint: ((text: string) => string) | undefined;
  private readonly handlers: SourcesPanelHandlers;
  private readonly done: (value?: void) => void;
  private readonly requestRender: () => void;
  private readonly matchesKey: (data: string, action: string) => boolean;
  private statusMessage = "";

  constructor(input: {
    state: SourcesState;
    handlers: SourcesPanelHandlers;
    paint?: (text: string) => string;
    pageSize?: number;
    matchesKey: (data: string, action: string) => boolean;
    done: (value?: void) => void;
    requestRender: () => void;
  }) {
    this.state = input.state;
    this.records = [...input.state.records.values()].sort((left, right) => {
      const leftSequence = left.lastSequence ?? 0;
      const rightSequence = right.lastSequence ?? 0;
      if (leftSequence !== rightSequence) return rightSequence - leftSequence;
      return left.id.localeCompare(right.id);
    });
    this.handlers = input.handlers;
    this.paint = input.paint;
    this.pageSize = input.pageSize ?? 12;
    this.matchesKey = input.matchesKey;
    this.done = input.done;
    this.requestRender = input.requestRender;
  }

  private get filter(): SourceFilter {
    return FILTERS[this.filterIndex] ?? "all";
  }

  private filtered(): readonly SourceRecord[] {
    return filterSources(this.records, this.filter, this.query);
  }

  private clampSelection(): void {
    const records = this.filtered();
    if (records.length === 0) {
      this.selected = 0;
      this.page = 0;
      return;
    }
    this.selected = Math.max(0, Math.min(this.selected, records.length - 1));
    const maxPage = Math.floor((records.length - 1) / this.pageSize);
    this.page = Math.max(0, Math.min(this.page, maxPage));
    if (this.selected < this.page * this.pageSize) this.page = Math.floor(this.selected / this.pageSize);
    if (this.selected >= (this.page + 1) * this.pageSize) this.page = Math.floor(this.selected / this.pageSize);
  }

  private bump(): void {
    this.version += 1;
    this.requestRender();
  }

  render(width: number): string[] {
    if (this.cachedWidth === width && this.cachedVersion === this.version) return this.cachedLines;
    this.clampSelection();
    this.cachedWidth = width;
    this.cachedVersion = this.version;
    this.cachedLines = renderPanel({
      records: this.filtered(),
      state: this.state,
      width,
      filter: this.filter,
      query: this.searchMode ? `${this.query}█` : this.query,
      selected: this.selected,
      page: this.page,
      pageSize: this.pageSize,
      ...(this.paint === undefined ? {} : { paint: this.paint }),
      ...(this.statusMessage.length === 0 ? {} : { status: this.statusMessage }),
    });
    return this.cachedLines;
  }

  handleInput(data: string): void {
    if (this.searchMode) {
      if (this.matchesKey(data, "tui.select.cancel")) {
        this.searchMode = false;
        this.bump();
        return;
      }
      if (this.matchesKey(data, "tui.select.confirm")) {
        this.searchMode = false;
        this.bump();
        this.openSelected();
        return;
      }
      if (data === "\u007f" || data === "\b") {
        this.query = this.query.slice(0, -1);
        this.selected = 0;
        this.bump();
        return;
      }
      if (data.length > 0 && data >= " " && data !== "\u007f") {
        this.query += data;
        this.selected = 0;
        this.bump();
      }
      return;
    }
    if (this.matchesKey(data, "tui.select.cancel")) {
      this.done();
      return;
    }
    if (this.matchesKey(data, "tui.select.up")) {
      this.selected = Math.max(0, this.selected - 1);
      this.bump();
      return;
    }
    if (this.matchesKey(data, "tui.select.down")) {
      this.selected = Math.min(this.filtered().length - 1, this.selected + 1);
      this.bump();
      return;
    }
    if (this.matchesKey(data, "tui.select.pageUp")) {
      this.selected = Math.max(0, this.selected - this.pageSize);
      this.bump();
      return;
    }
    if (this.matchesKey(data, "tui.select.pageDown")) {
      this.selected = Math.min(this.filtered().length - 1, this.selected + this.pageSize);
      this.bump();
      return;
    }
    if (this.matchesKey(data, "tui.input.tab")) {
      this.filterIndex = (this.filterIndex + 1) % FILTERS.length;
      this.selected = 0;
      this.page = 0;
      this.bump();
      return;
    }
    if (data === "/") {
      this.searchMode = true;
      this.bump();
      return;
    }
    const record = this.filtered()[this.selected];
    if (this.matchesKey(data, "tui.select.confirm") && record) {
      this.openSelected();
      return;
    }
    if (data === "y" && record) {
      void this.handlers.onCopy(record).then((result) => {
        this.statusMessage = result.ok ? "" : `Copy failed: ${result.reason}`;
        this.bump();
      });
    }
  }

  private openSelected(): void {
    const record = this.filtered()[this.selected];
    if (!record) return;
    if (record.kind === "image" || record.kind === "video" || record.uri.startsWith("attachment:")) {
      this.statusMessage = "Attachment details only";
      this.bump();
      return;
    }
    void this.handlers.onOpen(record).then((result) => {
      this.statusMessage = result.ok ? "" : `Open failed: ${result.reason}`;
      this.bump();
    });
  }

  invalidate(): void {
    this.bump();
  }
}
