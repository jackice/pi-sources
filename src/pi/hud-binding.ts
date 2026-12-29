import {
  contentBudget,
  renderPlainHud,
  type HudRenderModel,
  type HudTheme,
} from "../ui/hud-layout.js";

export interface HudComponent {
  render(width: number): string[];
  invalidate(): void;
  dispose(): void;
}

export interface HudTui {
  requestRender(): void;
}

export interface HudFactory {
  (tui: HudTui, theme: HudTheme): HudComponent;
}

/** 只暴露公开 `setWidget(key, factory)` 契约；不使用 controller 的瘦身 UI 类型。 */
export interface HudHostUi {
  setWidget(key: string, content: HudFactory | undefined): void;
}

export type HudRenderer = (
  model: HudRenderModel,
  contentWidth: number,
  theme: HudTheme,
) => readonly string[];

export interface HudBinding {
  update(model: HudRenderModel): void;
  clear(): void;
  dispose(): void;
}

function sameModel(a: HudRenderModel, b: HudRenderModel): boolean {
  return (
    a.total === b.total &&
    (a.attached ?? 0) === (b.attached ?? 0) &&
    a.accessed === b.accessed &&
    a.cited === b.cited &&
    a.icons === b.icons
  );
}

class HudWidget implements HudComponent {
  private cache: { width: number; version: number; fallback: boolean; lines: string[] } | undefined;
  disposed = false;

  constructor(private readonly binding: BoundHud) {}

  render(width: number): string[] {
    if (this.disposed) return [];
    const model = this.binding.model;
    const budget = contentBudget(width);
    if (!model || !budget) return [];
    const { version, fallback } = this.binding;
    const total = budget.content + budget.pad * 2;
    if (this.cache?.width === total && this.cache.version === version && this.cache.fallback === fallback) {
      return this.cache.lines;
    }
    let lines: readonly string[];
    if (fallback || !this.binding.renderer || !this.binding.theme) {
      this.binding.fallback = true;
      lines = renderPlainHud(model, budget.content);
    } else {
      try {
        lines = this.binding.renderer(model, budget.content, this.binding.theme);
      } catch {
        this.binding.fallback = true;
        this.binding.renderer = undefined;
        lines = renderPlainHud(model, budget.content);
      }
    }
    const rendered = lines.length === 0 ? [] : [`${" ".repeat(budget.pad)}${lines[0]}`];
    this.cache = { width: total, version, fallback: this.binding.fallback, lines: rendered };
    return rendered;
  }

  invalidate(): void {
    this.cache = undefined;
  }

  dispose(): void {
    this.cache = undefined;
    this.disposed = true;
  }
}

class BoundHud implements HudBinding {
  model: HudRenderModel | undefined;
  theme: HudTheme | undefined;
  tui: HudTui | undefined;
  renderer: HudRenderer | undefined;
  fallback: boolean;
  version = 0;

  private widget: HudWidget | undefined;
  private registered = false;
  private lost = false;
  private disposed = false;

  constructor(
    private readonly host: HudHostUi,
    private readonly key: string,
    renderer: HudRenderer | undefined,
  ) {
    this.renderer = renderer;
    this.fallback = renderer === undefined;
  }

  update(model: HudRenderModel): void {
    if (this.disposed || this.lost) return;
    if (this.registered && this.widget?.disposed) {
      this.registered = false;
      this.lost = true;
      return;
    }
    if (!this.registered) {
      this.model = model;
      this.version += 1;
      this.widget = new HudWidget(this);
      this.registered = true;
      try {
        this.host.setWidget(this.key, (tui, theme) => {
          this.tui = tui;
          this.theme = theme;
          return this.widget ?? new HudWidget(this);
        });
      } catch {
        this.registered = false;
        this.lost = true;
        this.widget.dispose();
        this.widget = undefined;
      }
      return;
    }
    if (this.model && sameModel(this.model, model)) return;
    this.model = model;
    this.version += 1;
    this.widget?.invalidate();
    try {
      this.tui?.requestRender();
    } catch {
      // 宿主重绘失败不向采集链路冒泡；下一次宿主重绘会使用新 model。
    }
  }

  clear(): void {
    if (this.disposed || this.lost || !this.registered) return;
    this.registered = false;
    if (this.widget?.disposed) {
      this.lost = true;
      return;
    }
    const widget = this.widget;
    this.widget = undefined;
    try {
      this.host.setWidget(this.key, undefined);
    } catch {
      this.lost = true;
      widget?.dispose();
      try {
        this.tui?.requestRender();
      } catch {
        // 组件已 dispose，下一次宿主重绘会得到空行。
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.registered = false;
    this.widget?.dispose();
    this.widget = undefined;
    this.tui = undefined;
    this.theme = undefined;
  }
}

export function createHudBinding(
  host: HudHostUi,
  key: string,
  renderer?: HudRenderer,
): HudBinding {
  return new BoundHud(host, key, renderer);
}
