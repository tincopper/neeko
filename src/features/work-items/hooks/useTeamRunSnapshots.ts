/**
 * team 执行记录的**快照刷新**（详情打开一次 + 手动刷新，**不轮询**）。
 *
 * # 为什么刷新在 hub 侧走 IPC，而不是前端自己算
 *
 * 「这个队做完了没有」的权威只有一处：团队板（`TeamTask` 显式声明）。前端手里那份
 * `WorkItemRun.snapshot` 是**缓存**，而复制一套 `TeamTaskState` 的终结判据就是一份必然陈旧
 * 的镜像（红线 17）。所以刷新 = 向后端问一次，后端再向团队域问一次。
 *
 * # 为什么按 run id 逐个刷新
 *
 * 一个工作项可能有 0..N 条 team 记录，而每条指向不同的团队（同一个工作项可以派多次）。
 * 批量命令要接受一个 id 列表并逐个读库，收益只是少一次 IPC 往返；而逐个刷让「某一条团队
 * 已被删除」只影响它自己（`Promise.allSettled`），不会让整排记录一起变成错误。
 *
 * # 代际守卫
 *
 * 详情岛会随选中项反复挂载/卸载，而每次刷新是 N 次 `invoke`。没有守卫的话，切到另一个工作项
 * 之后落地的旧响应会把**上一个工作项**的团队地址写进当前这一排记录 —— 点 [Open team] 就会
 * 打开另一个队的面板。这与 `workItemsStore` 的 `generation` 同一条纪律。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { refreshWorkItemTeamRun } from '../api/workItemsApi';
import type { TeamRunRefreshResult } from '../types';

export interface TeamRunSnapshots {
  /** `runId → 刷新结果`（新快照 + 团队地址）；失败时保留该 run 的上一份成功结果。 */
  byRunId: Record<string, TeamRunRefreshResult>;
  /** 再刷一遍（详情打开与手动 ↻ 共用）。 */
  refresh: () => void;
}

/**
 * 刷新一组 team 执行记录。
 *
 * @param teamRunIds 要刷新的 run id（调用方已经筛掉 single / flow —— 那两档后端会拒绝）。
 */
export function useTeamRunSnapshots(teamRunIds: readonly string[]): TeamRunSnapshots {
  // 数组身份每次渲染都会变；用拼接串当依赖，避免 effect 每帧重跑（那会变成轮询）。
  const key = teamRunIds.join(',');
  const ids = useMemo(() => (key === '' ? [] : key.split(',')), [key]);

  const [byRunId, setByRunId] = useState<Record<string, TeamRunRefreshResult>>({});
  const generation = useRef(0);

  const refresh = useCallback(() => {
    const mine = ++generation.current;
    if (ids.length === 0) {
      // 没有 team 记录 ⇒ 清空表（否则切到另一个工作项时旧的团队地址还留着）。
      setByRunId({});
      return;
    }
    // `Promise.resolve` 同 `useRunTeamWorkItem`：让同步失败也变成一条 `rejected` 结果，
    // 而不是让 `.map` 直接抛出（那会跳过下面的写回，表永远停在旧值）。
    const pending = ids.map((id) => Promise.resolve(refreshWorkItemTeamRun(id)));
    void Promise.allSettled(pending).then((results) => {
      if (mine !== generation.current) return;
      setByRunId((previous) => {
        const next: Record<string, TeamRunRefreshResult> = {};
        for (const id of ids) {
          if (previous[id] !== undefined) next[id] = previous[id];
        }
        results.forEach((result, index) => {
          // 局部失败保留旧快照，避免一次 IPC 错误抹掉可用的 Open team 入口。
          if (result.status === 'fulfilled') {
            // v16 之前的团队记录没有项目身份；它不能被 wrapper 误导到当前项目，
            // 所以按协议当作不可寻址，仍保留快照本身供用户查看。
            const value = result.value;
            if (value.target?.projectId === '') {
              next[ids[index]] = {
                ...value,
                run: {
                  ...value.run,
                  snapshot: {
                    ...value.run.snapshot,
                    state: 'unknown',
                    label: 'No longer available',
                  },
                },
                target: null,
              };
            } else {
              next[ids[index]] = value;
            }
          }
        });
        return next;
      });
    });
  }, [ids]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 打开详情即刷一次（项目既有模式，见 useLaunchableAgents / useDiffData）
    refresh();
    return () => {
      // 作废在飞响应：下一次挂载（可能是别的工作项）从新的一代开始。
      generation.current += 1;
    };
  }, [refresh]);

  return { byRunId, refresh };
}
