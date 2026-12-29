/**
 * HUD 的纯布局层：只有固定文字、计数与按宽度选择，不依赖任何运行时模块。
 * 调用方负责主题着色与外层缩进；这里接收内容预算。
 */
export const BOOK_GLYPH = "\u{F02D}";

const ICON_SEPARATOR = "│";
const ICON_STAT_SEPARATOR = "·";
const ASCII_SEPARATOR = "|";
const ASCII_STAT_SEPARATOR = "/";

export type HudTone = "plain" | "text" | "muted" | "accent";

export interface HudSegment {
  readonly text: string;
  readonly tone: HudTone;
}

export interface HudRenderModel {
  readonly total: number;
  readonly attached?: number;
  readonly accessed: number;
  readonly cited: number;
  readonly icons: boolean;
}

export interface HudTheme {
  fg(token: string, text: string): string;
  bold(text: string): string;
}

export type Measure = (text: string) => number;

interface Candidate {
  readonly text: string;
  readonly segments: readonly HudSegment[];
}

function count(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const truncated = Math.trunc(value);
  return truncated > 0 ? truncated : 0;
}

function candidate(segments: readonly HudSegment[]): Candidate {
  return { text: segments.map((segment) => segment.text).join(""), segments };
}

function identity(total: number, icons: boolean): HudSegment[] {
  const label: HudSegment = { text: `Sources ${total}`, tone: "text" };
  if (!icons) return [label];
  return [{ text: `${BOOK_GLYPH} `, tone: "accent" }, label];
}

function full(total: number, attached: number, accessed: number, cited: number, icons: boolean): HudSegment[] {
  const separator = icons ? ICON_STAT_SEPARATOR : ASCII_STAT_SEPARATOR;
  const stats =
    attached > 0
      ? `${attached} attached ${separator} ${accessed} accessed ${separator} ${cited} linked`
      : `${accessed} accessed ${separator} ${cited} linked`;
  return [
    ...identity(total, icons),
    { text: ` ${icons ? ICON_SEPARATOR : ASCII_SEPARATOR} `, tone: "muted" },
    { text: stats, tone: "muted" },
  ];
}

function compact(total: number, attached: number, accessed: number, cited: number, icons: boolean): HudSegment[] {
  const separator = icons ? ICON_STAT_SEPARATOR : ASCII_STAT_SEPARATOR;
  const stats = attached > 0 ? `T:${attached} A:${accessed} L:${cited}` : `A:${accessed} ${separator} L:${cited}`;
  return [
    ...identity(total, icons),
    { text: ` ${icons ? ICON_SEPARATOR : ASCII_SEPARATOR} `, tone: "muted" },
    { text: stats, tone: "muted" },
  ];
}

function candidates(model: HudRenderModel): Candidate[] {
  const total = count(model.total);
  const attached = count(model.attached ?? 0);
  const accessed = count(model.accessed);
  const cited = count(model.cited);
  const icons = model.icons;
  const list = [
    candidate(full(total, attached, accessed, cited, icons)),
    candidate(compact(total, attached, accessed, cited, icons)),
  ];
  if (icons) list.push(candidate(identity(total, true)));
  list.push(
    candidate(identity(total, false)),
    candidate([{ text: `S:${total}`, tone: "text" }]),
  );
  return list;
}

export function layoutHud(
  model: HudRenderModel,
  contentWidth: number,
  measure: Measure,
): readonly HudSegment[] | undefined {
  if (!Number.isFinite(contentWidth) || contentWidth <= 0) return undefined;
  const budget = Math.floor(contentWidth);
  for (const entry of candidates(model)) {
    if (measure(entry.text) <= budget) return entry.segments;
  }
  return undefined;
}

/** 着色模块不可用时的纯 ASCII 出口：与正常路径共用候选顺序和 0/1 行合同。 */
export function renderPlainHud(model: HudRenderModel, contentWidth: number): readonly string[] {
  const segments = layoutHud({ ...model, icons: false }, contentWidth, (text) => text.length);
  return segments ? [segments.map((segment) => segment.text).join("")] : [];
}

/** 旧 Text 的视觉行为：最多一列左侧留白，右侧只保留预算。 */
export function contentBudget(width: number): { readonly pad: number; readonly content: number } | undefined {
  if (!Number.isFinite(width) || width <= 0) return undefined;
  const total = Math.floor(width);
  const pad = Math.min(1, Math.max(0, Math.floor((total - 1) / 2)));
  const content = total - 2 * pad;
  return content <= 0 ? undefined : { pad, content };
}
