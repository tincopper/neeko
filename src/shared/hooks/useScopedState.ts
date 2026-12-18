/**
 * 「状态带输入键」的通用实现：键不匹配时**派生为空**，不靠 effect 复位。
 *
 * ## 为什么需要这个形状
 *
 * 切换输入（项目 / 语言 / workspace）时，旧状态必须立刻不可渲染。两种写法：
 *
 * | 写法 | 问题 |
 * | --- | --- |
 * | effect 里 `setState(empty)` | 复位发生在**提交之后** ⇒ 新输入的首帧仍渲染旧数据（用户可见「切项目后还是旧内容」） |
 * | 状态自带键，派生时判键 | 陈旧数据**不可表示**：键一变，派生结果就是空，没有窗口期 |
 *
 * 本 hook 只承载第二个写法里那段重复的样板（`{key, value}` 包装 + 判键 + 写入时
 * 自动绑定当前键）。业务语义（哪些状态、空值是什么）仍留在调用方。
 *
 * ## 契约
 *
 * - **读**：`state.key === key ? state.value : empty`（`empty` 必须是**稳定引用**，
 *   否则每次渲染都产出新对象，把下游 memo 全部击穿）；
 * - **写**：写入永远落在**当前键**的槽位；键不匹配时从 `empty` 起算（旧槽自然被丢弃）；
 * - `update` 返回原对象 ⇒ 不产生新 state（避免无意义通知）。
 *
 * ## 只保留一个槽（决策，不是缺陷）
 *
 * 「带键」解决的是**陈旧数据不可渲染**，不是「跨键记忆」。因此只持有一个槽：
 * 切到 B 并在 B 上写过之后，A 的旧值被覆盖；切回 A 得到空值（重新加载）。
 * 若要做跨键记忆，形状应是 `Map<key, T>` + 淘汰策略 —— 那是另一个需求
 * （当前没有消费者需要它，YAGNI），不要在这里悄悄改成多槽。
 */
import { useCallback, useState } from 'react';

/** 带输入键的状态槽。 */
interface ScopedSlot<T> {
  key: string;
  value: T;
}

/** 初始槽：`key` 用空串（真实输入键不会是空串，因此首帧必然判为陈旧 ⇒ 派生空值）。 */
const EMPTY_KEY = '';

/**
 * @param key 当前输入键（项目 + 语言集合等；变化即作废旧值）
 * @param empty 键不匹配时使用的**稳定引用**空值（模块级常量，不要内联 `new Map()`）
 */
export function useScopedState<T>(key: string, empty: T): [T, (update: (prev: T) => T) => void] {
  const [slot, setSlot] = useState<ScopedSlot<T>>(() => ({ key: EMPTY_KEY, value: empty }));

  const value = slot.key === key ? slot.value : empty;

  const setValue = useCallback(
    (update: (prev: T) => T) => {
      setSlot((current) => {
        const base = current.key === key ? current.value : empty;
        const next = update(base);
        // 同一引用 ⇒ 状态未变，不通知订阅者（`Map`/`Set` 原地修改的调用方会漏更新，
        // 这是有意的：调用方必须返回新对象，与 zustand/React 的不可变约定一致）。
        return next === base ? current : { key, value: next };
      });
    },
    [key, empty],
  );

  return [value, setValue];
}
