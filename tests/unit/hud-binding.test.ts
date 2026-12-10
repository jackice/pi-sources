import { describe, expect, it } from "vitest";

import {
  createHudBinding,
  type HudComponent,
  type HudHostUi,
  type HudRenderer,
} from "../../src/pi/hud-binding.js";
import type { HudRenderModel, HudTheme } from "../../src/ui/hud-layout.js";

const model = (total: number): HudRenderModel => ({ total, accessed: total, cited: 0, icons: true });

interface HostState {
  factoryCalls: number;
  undefinedWrites: number;
  renders: number;
  component: HudComponent | undefined;
  tui: { requestRender(): void };
  theme: HudTheme;
}

function fakeHost(): { host: HudHostUi; state: HostState } {
  const state: HostState = {
    factoryCalls: 0,
    undefinedWrites: 0,
    renders: 0,
    component: undefined,
    tui: { requestRender: () => (state.renders += 1) },
    theme: { fg: (_token, text) => text, bold: (text) => text },
  };
  const host: HudHostUi = {
    setWidget(key, content) {
      void key;
      if (content === undefined) {
        state.component?.dispose();
        state.component = undefined;
        state.undefinedWrites += 1;
        return;
      }
      state.factoryCalls += 1;
      state.component?.dispose();
      state.component = content(state.tui, state.theme);
    },
  };
  return { host, state };
}

function recordingRenderer(): { calls: { width: number; theme: object }[]; render: HudRenderer } {
  const calls: { width: number; theme: object }[] = [];
  return {
    calls,
    render(_model, width, theme) {
      calls.push({ width, theme });
      return [`T${_model.total}`];
    },
  };
}

function component(state: HostState): HudComponent {
  if (!state.component) throw new Error("widget not registered");
  return state.component;
}

describe("HUD 宿主绑定", () => {
  it("首次更新注册一次 factory，不额外请求重绘", () => {
    const { host, state } = fakeHost();
    const binding = createHudBinding(host, "pi-sources", recordingRenderer().render);
    binding.update(model(2));
    binding.update(model(2));
    expect(state.factoryCalls).toBe(1);
    expect(state.renders).toBe(0);
  });

  it("model 变化才请求重绘一次，缓存随 model 失效", () => {
    const { host, state } = fakeHost();
    const renderer = recordingRenderer();
    const binding = createHudBinding(host, "pi-sources", renderer.render);
    binding.update(model(2));
    binding.update(model(2));
    expect(state.renders).toBe(0);
    binding.update(model(3));
    expect(state.renders).toBe(1);
    binding.update({ ...model(3), icons: false });
    expect(state.renders).toBe(2);
    component(state).render(40);
    expect(renderer.calls).toHaveLength(1);
  });

  it("按内容预算加一列前置空格并缓存同一宽度", () => {
    const { host, state } = fakeHost();
    const renderer = recordingRenderer();
    const binding = createHudBinding(host, "pi-sources", renderer.render);
    binding.update(model(2));
    expect(component(state).render(120)).toEqual([" T2"]);
    expect(component(state).render(120)).toEqual([" T2"]);
    expect(renderer.calls).toHaveLength(1);
    expect(renderer.calls[0]).toEqual({ width: 118, theme: state.theme });
    expect(component(state).render(2)).toEqual(["T2"]);
    expect(renderer.calls).toHaveLength(2);
    expect(renderer.calls[1]).toEqual({ width: 2, theme: state.theme });
  });

  it("invalidate 丢弃缓存，下一帧重新读取当前主题代理", () => {
    const { host, state } = fakeHost();
    let marker = "A";
    state.theme = { fg: (_token, text) => `${marker}${text}`, bold: (text) => text };
    const seen: string[] = [];
    const renderer: HudRenderer = (_model, _width, theme) => {
      seen.push(theme.fg("text", "x"));
      return ["T2"];
    };
    const binding = createHudBinding(host, "pi-sources", renderer);
    binding.update(model(2));
    component(state).render(80);
    component(state).render(80);
    expect(seen).toEqual(["Ax"]);
    marker = "B";
    component(state).invalidate();
    component(state).render(80);
    expect(seen).toEqual(["Ax", "Bx"]);
  });

  it("V04: 非法或零宽度返回 0 行", () => {
    const { host, state } = fakeHost();
    const binding = createHudBinding(host, "pi-sources", recordingRenderer().render);
    binding.update(model(2));
    for (const width of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(component(state).render(width)).toEqual([]);
    }
  });

  it("V11: 渲染器缺失或抛错时锁定纯 ASCII 降级", () => {
    const missing = fakeHost();
    const fallback = createHudBinding(missing.host, "pi-sources");
    fallback.update({ total: 2, accessed: 2, cited: 0, icons: true });
    expect(component(missing.state).render(40)).toEqual([" Sources 2 | 2 accessed / 0 linked"]);

    const broken = fakeHost();
    let attempts = 0;
    const throwing: HudRenderer = () => {
      attempts += 1;
      throw new Error("hud render failed");
    };
    const guarded = createHudBinding(broken.host, "pi-sources", throwing);
    guarded.update(model(2));
    expect(component(broken.state).render(40)).toEqual([" Sources 2 | 2 accessed / 0 linked"]);
    expect(component(broken.state).render(80)).toEqual([" Sources 2 | 2 accessed / 0 linked"]);
    expect(attempts).toBe(1);
  });

  it("V09: 宿主替换 key 后旧绑定不再清除新 owner", () => {
    const { host, state } = fakeHost();
    const first = createHudBinding(host, "pi-sources", recordingRenderer().render);
    first.update(model(2));
    const firstComponent = component(state);
    const second = createHudBinding(host, "pi-sources", recordingRenderer().render);
    second.update(model(5));
    expect(state.component).not.toBe(firstComponent);
    expect(firstComponent.render(80)).toEqual([]);

    first.clear();
    expect(state.undefinedWrites).toBe(0);
    expect(component(state).render(80)).toEqual([" T5"]);

    second.clear();
    expect(state.undefinedWrites).toBe(1);
    expect(state.component).toBeUndefined();
    second.clear();
    expect(state.undefinedWrites).toBe(1);
  });

  it("dispose 幂等，释放后不写 key、不请求重绘、不再渲染", () => {
    const { host, state } = fakeHost();
    const binding = createHudBinding(host, "pi-sources", recordingRenderer().render);
    binding.update(model(2));
    const widget = component(state);
    binding.dispose();
    binding.dispose();
    widget.dispose();
    expect(state.undefinedWrites).toBe(0);
    expect(widget.render(80)).toEqual([]);
    expect(state.renders).toBe(0);
    binding.update(model(9));
    expect(state.factoryCalls).toBe(1);
    expect(state.renders).toBe(0);
  });
});

describe("HUD 故障与规模", () => {
  it("V11: factory 注册失败只禁用本次挂载的 HUD", () => {
    const state = { factoryCalls: 0, undefinedWrites: 0, renders: 0 };
    const host: HudHostUi = {
      setWidget() {
        state.factoryCalls += 1;
        throw new Error("setWidget unavailable");
      },
    };
    const binding = createHudBinding(host, "pi-sources", recordingRenderer().render);
    expect(() => binding.update(model(2))).not.toThrow();
    expect(() => binding.update(model(3))).not.toThrow();
    expect(() => binding.clear()).not.toThrow();
    expect(state.factoryCalls).toBe(1);
    expect(state.undefinedWrites).toBe(0);
  });

  it("V11: 清除失败会 dispose 旧组件并停止该绑定", () => {
    const { host, state } = fakeHost();
    const binding = createHudBinding(host, "pi-sources", recordingRenderer().render);
    binding.update(model(2));
    const stale = state.component;
    host.setWidget = () => {
      throw new Error("clear failed");
    };
    expect(() => binding.clear()).not.toThrow();
    expect(stale?.render(80)).toEqual([]);
    expect(() => binding.update(model(3))).not.toThrow();
    expect(state.factoryCalls).toBe(1);
  });

  it("V16: 1000 次相同 render 只布局一次，缩放与绑定切换无积累", () => {
    const { host, state } = fakeHost();
    const renderer = recordingRenderer();
    const binding = createHudBinding(host, "pi-sources", renderer.render);
    binding.update(model(2));
    for (let index = 0; index < 1000; index += 1) component(state).render(80);
    expect(renderer.calls).toHaveLength(1);
    for (let index = 0; index < 100; index += 1) component(state).render(index % 2 === 0 ? 80 : 100);
    // 单条缓存只命中上一宽度；交替缩放必须重新布局，不得缓存多份。
    expect(renderer.calls.length).toBeLessThanOrEqual(101);
    for (let index = 0; index < 100; index += 1) component(state).render(80);
    expect(renderer.calls.length).toBeLessThanOrEqual(102);
    binding.clear();
    expect(state.component).toBeUndefined();
    for (let index = 0; index < 50; index += 1) {
      const switched = createHudBinding(host, "pi-sources", renderer.render);
      switched.update(model(index + 3));
      switched.clear();
      expect(state.component).toBeUndefined();
    }
    expect(state.undefinedWrites).toBe(51);
  });
});
