// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { centerGeometryOf } from '../centerGeometry';

/**
 * 中心区几何的**四态矩阵**（`AppCenter` 只消费这里的输出）。
 *
 * 这些断言的价值不在「布尔运算对不对」，而在把两条不变量钉成可执行的：
 * 1. `tasksOwnsCenter` 与 `tasksInSplit` **永不同时为真** —— 否则会有两份 Tasks 子树；
 * 2. 铺满/还原入口只在「有真内容」时出现。
 *
 * 每条用例都配一条反例注释，说明它挡的是哪种真实缺陷。
 */
describe('centerGeometryOf', () => {
  it('tasks 未激活：两边都不挂，入口也不显示', () => {
    const geometry = centerGeometryOf({
      tasksActive: false,
      hasRealContent: true,
      tasksMaximized: true,
    });

    expect(geometry.tasksOwnsCenter).toBe(false);
    expect(geometry.tasksInSplit).toBe(false);
    expect(geometry.canMaximizeTasks).toBe(false);
  });

  it('有真内容 + 未铺满：走分栏右格（默认形态）', () => {
    const geometry = centerGeometryOf({
      tasksActive: true,
      hasRealContent: true,
      tasksMaximized: false,
    });

    expect(geometry.tasksInSplit).toBe(true);
    expect(geometry.tasksOwnsCenter).toBe(false);
    expect(geometry.canMaximizeTasks).toBe(true);
  });

  it('有真内容 + 铺满：分栏格让位，独占中心顶上', () => {
    const geometry = centerGeometryOf({
      tasksActive: true,
      hasRealContent: true,
      tasksMaximized: true,
    });

    expect(geometry.tasksOwnsCenter).toBe(true);
    // 关键不变量：铺满时分栏右格**必须**不挂载，否则两份 Tasks 子树同时在场。
    expect(geometry.tasksInSplit).toBe(false);
    expect(geometry.canMaximizeTasks).toBe(true);
  });

  it('无真内容：自动全宽，且不给切换入口（已全宽，入口无意义）', () => {
    const geometry = centerGeometryOf({
      tasksActive: true,
      hasRealContent: false,
      tasksMaximized: false,
    });

    expect(geometry.tasksOwnsCenter).toBe(true);
    expect(geometry.tasksInSplit).toBe(false);
    expect(geometry.canMaximizeTasks).toBe(false);
  });

  it('无真内容 + 铺满偏好：仍自动全宽，入口依旧不显示', () => {
    const geometry = centerGeometryOf({
      tasksActive: true,
      hasRealContent: false,
      tasksMaximized: true,
    });

    expect(geometry.tasksOwnsCenter).toBe(true);
    expect(geometry.tasksInSplit).toBe(false);
    expect(geometry.canMaximizeTasks).toBe(false);
  });

  it('铺满偏好不影响「tasks 未激活」这一档（离开视图即不占几何）', () => {
    const geometry = centerGeometryOf({
      tasksActive: false,
      hasRealContent: false,
      tasksMaximized: true,
    });

    expect(geometry.tasksOwnsCenter).toBe(false);
    expect(geometry.tasksInSplit).toBe(false);
  });

  it('全部 8 种组合里 tasksOwnsCenter 与 tasksInSplit 永不共存', () => {
    const violations: string[] = [];

    for (const tasksActive of [false, true]) {
      for (const hasRealContent of [false, true]) {
        for (const tasksMaximized of [false, true]) {
          const geometry = centerGeometryOf({ tasksActive, hasRealContent, tasksMaximized });

          if (geometry.tasksOwnsCenter && geometry.tasksInSplit) {
            violations.push(JSON.stringify({ tasksActive, hasRealContent, tasksMaximized }));
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
