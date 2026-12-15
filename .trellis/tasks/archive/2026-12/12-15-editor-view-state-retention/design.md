# 设计：编辑器视图现场跨 unmount 保真

## 1. 三条不变量（问题从这里长出来）

现在的代码把「`scrollTop === 0`」当成事实，但隐藏（`display:none`）/ 未测量 / 已 detach 的元素
根本没有布局盒 —— 读到的 0 是**没有布局**，不是「滚到顶部」。三条不变量缺一个就复现症状：

| 编号 | 不变量 | 违反后的症状 |
|---|---|---|
| I1 | **有布局盒才是事实**：`isConnected && clientHeight > 0 && scrollHeight > 0` 才允许写快照 | FileViewer 保活的隐藏 file tab 卸载/几何变化时把 `0` 写进快照，覆盖真实位置 |
| I2 | **恢复完成前不写**：视图刚创建时的 `scrollTop=0` / `selection=(0,0)` 是初值，不是用户状态 | 挂载期 `geometryChanged` 把初值写回缓存，把真快照冲掉 |
| I3 | **测量完成才恢复，未就绪就挂起**：不得 `min(snap.top, max)` 在 `max === 0` 时 clamp 落盘 | 恢复成 0，且被 I2 的写入锁死 |

> 现机制只做对了一半：`useNavigateGoal` 已有「就绪屏障」（`view.requestMeasure` + 微任务，
> 注释写明它是替代「猜一帧够不够的 rAF」）。快照恢复没跟上同一套手法，仍用 rAF 猜帧。

## 2. 编辑器：每视图的状态机

```
restore: pending ──┬─(无快照 / 消费了导航目标)────────────▶ done
                   └─(有布局盒 + requestMeasure 拿到 max)──▶ done
```

**写允许** 当且仅当 `restore === 'done' && isLaidOut(view.scrollDOM)`。

### 2.1 纯判据（放 `src/shared/utils/editorViewState.ts`）

```ts
/** 「有布局盒」= 有高度且内容高度 > 0。0 是「没有布局」，不是「在顶部」。 */
export function hasLayoutBox(viewport: number, content: number): boolean {
  return viewport > 0 && content > 0;
}

/**
 * 快照要落到的 scrollTop。`content === 0`（未测量）返回 `null` = 挂起，**不得** clamp 成 0。
 * 视口比内容大时 max=0 是真实值（正常 clamp）。
 */
export function targetScrollTop(snapTop: number, viewport: number, content: number): number | null {
  if (!hasLayoutBox(viewport, content)) return null;
  return Math.min(Math.max(0, snapTop), Math.max(0, content - viewport));
}
```

**为什么拆成纯函数**：判据只有一处实现，jsdom 里可直接断言（不必造布局）；变异验证有靶子。

### 2.2 `useEditorViewSnapshot` 改造

新增参数 `isActive: boolean`（`FileEditor` 已经算好并传给 `useFileEditorHierarchy`，这里同步传）。
新状态（ref，不入渲染）：`restoreRef: 'pending' | 'done'`。

```ts
// 写侧：三道门（I1 + I2）
const saveEditorSnapshot = useCallback(() => {
  const view = editorViewRef.current;
  if (!view || restoreRef.current !== 'done') return;              // I2
  const scroller = view.scrollDOM;
  if (!scroller.isConnected) return;
  if (!hasLayoutBox(scroller.clientHeight, scroller.scrollHeight)) return; // I1
  // …保持现有 setViewSnapshot 写法（selection toJSON + scrollTop）
}, [tabKey, tabId]);
```

> `viewStatePublisher.publish` 调的就是这个 `saveSnapshot`，所以 I1/I2 一次收口到它的**唯一**
> 写入函数，不需要在 publisher 里再加判断。

```ts
// 读侧：就绪屏障 + 可重入挂起
const tryRestore = useCallback(() => {
  if (restoreRef.current === 'done') return;
  if (consumeOnViewCreate()) { restoreRef.current = 'done'; return; }   // 用户意图 > 快照（R6）
  const snap = getViewSnapshot(tabKey, tabId, 'editor');
  if (!snap) { restoreRef.current = 'done'; return; }

  const apply = () => {
    const view = editorViewRef.current;
    if (!view) return;
    const scroller = view.scrollDOM;
    const target = targetScrollTop(snap.scrollTop, scroller.clientHeight, scroller.scrollHeight);
    if (target === null) return;                 // 仍无布局盒 ⇒ 留在 pending，等下次触发
    if (snap.selection) {
      const len = view.state.doc.length;
      if (snap.selection.ranges.every((r) => r.anchor <= len && r.head <= len)) {
        view.dispatch({ selection: EditorSelection.fromJSON(snap.selection), scrollIntoView: false });
      }
    }
    scroller.scrollTop = target;
    restoreRef.current = 'done';
  };

  // 就绪屏障：CM 写阶段禁止 dispatch，故 write 只武装微任务（与 useNavigateGoal 同一手法）
  view.requestMeasure({
    read: () => undefined,
    write: () => queueMicrotask(apply),
  });
}, [...]);
```

**触发点（`tryRestore` 的三条入口）**

| 触发 | 为什么 |
|---|---|
| `handleCreateEditor`（新建/重建视图） | 挂载即试一次 |
| `isActive` 由 false → true | 隐藏 tab 在 FileViewer 里一直挂着，变可见才有布局盒 |
| `viewEpoch` 变化（视图重建 / reload） | 与 `useNavigateGoal` 的重放触发同一节奏 |

> 第 3 条要注意：`resetEditorRestored()`（reload 后）语义**保留** —— 它把 `restoreRef`
> 重置为 `'pending'` 并再 `tryRestore()`，与现状等价（原先只是把 `editorRestoredRef` 置 false）。

**为什么不用「循环 rAF 重试」**：隐藏 tab 的 rAF 循环永远空转（每帧一次强制布局读）。
触发都是事件（挂载 / 变可见 / 重建），挂起态只存一个布尔，不占帧预算。

**`isActive` 不参与「能否恢复」的判断**，只做触发：布局盒判据本身已经覆盖隐藏（
`clientHeight === 0`）。避免出现「isActive 说可恢复但没布局 / 反之」的第二套判断。

### 2.3 `useViewStatePublisher` 的 `setCursorPosition`（**本次不动**）

隐藏编辑器收到几何更新时也会写 `useEditorStore.setCursorPosition`（状态栏光标串）。
它与快照是两条规则（那条要判「状态栏显示哪个 tab 的光标」），且 jsdom 里 `clientHeight === 0`
会让它全灭、打掉现有组字测试。**本次刻意不改**，只把 `saveSnapshot` 收口到同一条守卫。

## 3. 同族预览容器（R5）

`MarkdownScrollContainer`（variant `markdown` / `json`）、`SvgPreview`（`svg`）、
`InlineHtmlPreview`（`html`）三处是同一形状：读 scrollTop → 写快照；挂载/内容变化 → clamp 恢复。
各自都有 1) 隐藏/未测时卸写 0、2) rAF clamp 成 0 两处漏。

抽一个共享 hook：`src/features/editor/hooks/useScrollPortSnapshot.ts`

```ts
export interface ScrollPort {
  read(): number;            // 当前滚动位置（div.scrollTop / iframe win.scrollY）
  viewport(): number;        // 视口高（div.clientHeight / iframe win.innerHeight）
  content(): number;         // 内容高（div.scrollHeight / iframe docElement.scrollHeight）
  write(top: number): void;
}

export function useScrollPortSnapshot(args: {
  tabKey: string;
  tabId: string;
  variant: ViewVariant;
  /** 可见性：变为 true 时补一次挂起的恢复（隐藏挂载时测不了）。 */
  active: boolean;
  /** 内容/重新加载的代数（markdown 的 content、iframe 的 load 计数）。变化即重放 clamp 恢复。 */
  generation: unknown;
  /** 取当前滚动端口；组件未就绪（iframe 未 load）返回 null。 */
  port: () => ScrollPort | null;
}): { save(): void }
```

行为与编辑器同判据：
- `save()`：`hasLayoutBox(port.viewport(), port.content())` 且已完成首次恢复才写；
- 恢复：`targetScrollTop(snap.scrollTop, …) === null` ⇒ 挂起，等 `active` / `generation` 变化再试；
- 组件分别在 `onScroll`（节流后）与卸载 cleanup 调 `save()`；
- `SvgPreview` / `InlineHtmlPreview` 的 iframe 端口在 `onLoad` 时构造（此时才有 `contentWindow`），
  所以 `generation` 用 load 计数器表达。

**组件改动**：三个组件删掉各自快照逻辑，改用该 hook；`FileEditorView` 增加 `isActive` prop
并下传给预览容器（`FileEditor` 已有 `isActive`）。

## 4. 依赖与边界

- `shared/utils/editorViewState.ts` 只新增两个纯函数 + 保留现有 get/set/clear API（键身份不变）。
- `useScrollPortSnapshot` 在 `features/editor/hooks/`，import 仅 `shared/utils/editorViewState`。
- 不新增 store 字段（快照仍模块级缓存；高频写 store = 重渲染风暴）。
- 不引入跨域 import（`shared` 不 import `features`）。

## 5. 测试策略（jsdom 里把「布局盒」造出来）

jsdom 的 `clientHeight / scrollHeight` 恒 0 ⇒ 旧测试从未覆盖恢复路径。本次新增测试辅助：

```ts
// src/testing/layout.ts（测试专用，不进生产 import 图）
export function stubLayout(el: HTMLElement, metrics: { clientHeight: number; scrollHeight: number }): void
// defineProperty 覆写 clientHeight/scrollHeight（可改值），并把 scrollTop 做成可写可读的属性
```

覆盖点（详见 implement.md）：
- 纯函数 `hasLayoutBox` / `targetScrollTop`（I1 / I3 的直接断言）
- `useEditorViewSnapshot`：挂起恢复 → 给布局 → 恢复成功；隐藏期间写被拒（变异验证）
- `FileViewer` 路径：Agent tab 卸载 → 切回（A4）、切项目再切回（A5）——用组件级测试模拟
  `display:none`（`stubLayout` 把隐藏元素的 metrics 置 0）

## 6. 明确不做

- 不改 `FileViewer` 的「按需挂载（非激活 kind 不渲染）」结构（R4 明令）。
- 不改 `setCursorPosition` 的写入策略（见 §2.3）。
- 不给 `viewStateSnapshot` 加持久化（跨重启不需要）。
- 不扩到 diff / 终端 / 其它滚动区（其现状与本次症状无关；若以后要，走同一对纯判据）。

## 7. 风险

| 风险 | 对策 |
|---|---|
| 恢复挂起永远不解除（某路径既不变可见也不触发） | 三条触发入口都接上；挂起只是布尔不循环；测试覆盖「隐藏挂载 → 变可见恢复」 |
| 现有测试因写守卫变红（jsdom 无布局） | 测试统一走 `stubLayout` 造布局盒；**不放宽生产守卫**，只补夹具 |
| `requestMeasure` 微任务在视图销毁后跑 | 复用 `isViewDestroyed(view)`（`useNavigateGoal` 同款），销毁则放弃 |
| 恢复 dispatch 改动选区触发 `selectionSet` → 写快照 | 恢复完先置 `done` 再写（`apply` 内顺序：dispatch → set scrollTop → `done`）；selector 写由 `save` 内 `done` 判定挡住 |
| 预览 hook 抽象泄漏（iframe 与 div 差异） | 端口接口只有 4 个纯读/写方法，差异留在组件 `port()` 构造里 |
