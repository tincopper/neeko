/**
 * 测试夹具：给 DOM 元素装上「布局盒」（jsdom 无布局树，clientHeight / scrollHeight 恒 0）。
 *
 * 为什么必须有它：生产判据 `hasLayoutBox(viewport, content)` 把 `0` 解释成「没有布局」，
 * 在 jsdom 里所有依赖布局盒的路径（快照写入 / 恢复）默认全被拦下 —— 不造布局盒的用例
 * 测不到真实行为。
 *
 * 测试专用：不进生产 import 图。
 */
export interface LayoutMetrics {
  clientHeight: number;
  scrollHeight: number;
}

export type LayoutStub = ((next: Partial<LayoutMetrics>) => void) & {
  /** 删除覆写属性，恢复 jsdom 原生（无布局盒）行为。 */
  restore(): void;
};

const OVERRIDDEN_KEYS = ['clientHeight', 'scrollHeight', 'scrollTop'] as const;

export function stubLayout(el: HTMLElement, init: LayoutMetrics): LayoutStub {
  let metrics: LayoutMetrics = { ...init };
  // 局部变量承载 scrollTop：jsdom 的 scrollTop 依赖布局机制，显式接管后行为完全可控。
  let scrollTop = el.scrollTop;

  // 记录自有属性描述符（通常是 undefined，属性来自原型）；restore 时按原样还原。
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of OVERRIDDEN_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(el, key));
  }

  Object.defineProperty(el, 'clientHeight', {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Number.isFinite(value) ? value : 0;
    },
  });

  const setter = ((next: Partial<LayoutMetrics>) => {
    metrics = { ...metrics, ...next };
  }) as LayoutStub;

  setter.restore = () => {
    for (const key of OVERRIDDEN_KEYS) {
      const descriptor = saved.get(key);
      if (descriptor === undefined) delete (el as unknown as Record<string, unknown>)[key];
      else Object.defineProperty(el, key, descriptor);
    }
  };

  return setter;
}
