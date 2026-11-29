// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { canMove, enterDriver, isGated, stageNodes } from '../stageRail';
import type { StagePlan } from '../types';

/** 与后端 `StagePlan::default()` 同形：5 个阶段、只连相邻两两（双向）。 */
const PLAN: StagePlan = {
  stages: ['Backlog', 'Ready', 'In Progress', 'Review', 'Done'],
  transitions: [
    { from: 'Backlog', to: 'Ready' },
    { from: 'Ready', to: 'Backlog' },
    { from: 'Ready', to: 'In Progress' },
    { from: 'In Progress', to: 'Ready' },
    { from: 'In Progress', to: 'Review' },
    { from: 'Review', to: 'In Progress' },
    { from: 'Review', to: 'Done' },
    { from: 'Done', to: 'Review' },
  ],
};

describe('canMove', () => {
  it('相邻两个方向都允许', () => {
    expect(canMove(PLAN, 'Ready', 'In Progress')).toBe(true);
    expect(canMove(PLAN, 'In Progress', 'Ready')).toBe(true);
  });

  it('跨阶段被拒绝（需要先经过中间阶段）', () => {
    expect(canMove(PLAN, 'Backlog', 'Done')).toBe(false);
    expect(canMove(PLAN, 'Backlog', 'In Progress')).toBe(false);
  });

  it('同一个 stage 不算流转', () => {
    expect(canMove(PLAN, 'Ready', 'Ready')).toBe(false);
  });

  it('未知来源 stage 一律拒绝', () => {
    expect(canMove(PLAN, 'Archive', 'Ready')).toBe(false);
  });

  it('transitions 由后端下发 —— 跳级被后端允许时前端自动跟随', () => {
    const jumpPlan: StagePlan = {
      stages: ['A', 'B', 'C'],
      transitions: [{ from: 'A', to: 'C' }],
    };
    expect(canMove(jumpPlan, 'A', 'C')).toBe(true);
  });
});

describe('stageNodes', () => {
  it('当前 stage 是 current，相邻是 reachable，其余 locked', () => {
    // 只比 status：节点还带 `gated` / `driver` 两个状态机数据位（各自有用例）。
    expect(stageNodes(PLAN, 'In Progress').map((node) => node.status)).toEqual([
      'locked',
      'reachable',
      'current',
      'reachable',
      'locked',
    ]);
  });

  it('首尾只各有一个相邻节点', () => {
    expect(stageNodes(PLAN, 'Backlog').map((n) => n.status)).toEqual([
      'current',
      'reachable',
      'locked',
      'locked',
      'locked',
    ]);
    expect(stageNodes(PLAN, 'Done').map((n) => n.status)).toEqual([
      'locked',
      'locked',
      'locked',
      'reachable',
      'current',
    ]);
  });

  it('当前 stage 不在 plan 里时一个 current 都没有（不猜位置）', () => {
    expect(stageNodes(PLAN, 'Archive').some((n) => n.status === 'current')).toBe(false);
  });

  it('节点顺序与 plan.stages 一致（不是按 status 排序）', () => {
    expect(stageNodes(PLAN, 'Review').map((n) => n.stage)).toEqual(PLAN.stages);
  });
});

/**
 * 状态机数据（design §13）：驱动方式与闸门**全部由后端下发**，前端只展示。
 *
 * 这个夹具与 `StagePlan::default()` 逐项同形（Rust 侧 `the_default_plan_declares_drivers_and_gates`
 * 钉住同一张表）：`Ready → In Progress` 由执行开始驱动、`In Progress → Review` 由执行结束驱动、
 * 只有 `Review` 是闸门。
 */
const STATE_MACHINE_PLAN: StagePlan = {
  stages: ['Backlog', 'Ready', 'In Progress', 'Review', 'Done'],
  transitions: [
    { from: 'Backlog', to: 'Ready', driver: 'manual' },
    { from: 'Ready', to: 'Backlog', driver: 'manual' },
    { from: 'Ready', to: 'In Progress', driver: 'run_started' },
    { from: 'In Progress', to: 'Ready', driver: 'manual' },
    { from: 'In Progress', to: 'Review', driver: 'run_settled' },
    { from: 'Review', to: 'In Progress', driver: 'manual' },
    { from: 'Review', to: 'Done', driver: 'manual' },
    { from: 'Done', to: 'Review', driver: 'manual' },
  ],
  gates: ['Review'],
};

describe('isGated', () => {
  it('只有后端声明的闸门阶段为 true', () => {
    expect(isGated(STATE_MACHINE_PLAN, 'Review')).toBe(true);
    expect(isGated(STATE_MACHINE_PLAN, 'In Progress')).toBe(false);
  });

  it('缺失 gates 字段时按「没有闸门」降级，不抛异常', () => {
    expect(isGated(PLAN, 'Review')).toBe(false);
  });
});

describe('enterDriver', () => {
  it('读的是到达该阶段的那条边（不是离开它的边）', () => {
    expect(enterDriver(STATE_MACHINE_PLAN, 'In Progress')).toBe('run_started');
    expect(enterDriver(STATE_MACHINE_PLAN, 'Review')).toBe('run_settled');
  });

  it('轨首项没有入边 → null', () => {
    expect(enterDriver(STATE_MACHINE_PLAN, 'Backlog')).toBeNull();
  });
});

describe('stageNodes 暴露状态机数据', () => {
  it('每个节点都带上闸门与驱动方式（供 rail 显示「这里要你点头」）', () => {
    const nodes = stageNodes(STATE_MACHINE_PLAN, 'In Progress');

    expect(nodes.map((node) => node.gated)).toEqual([false, false, false, true, false]);
    expect(nodes.map((node) => node.driver)).toEqual([
      null,
      'manual',
      'run_started',
      'run_settled',
      'manual',
    ]);
  });
});
