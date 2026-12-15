# 编辑器视图现场（scroll/selection）跨 unmount 保真

## Goal

同一个 file tab 的阅读现场（滚动位置 + 光标 / 选区）必须跨**组件卸载**保留：
从 Agent tab 切回文件 tab、项目切换再切回、同项目多 file tab 之间来回切，
编辑器都停在离开时的位置，而不是回到顶部、光标归零。

## Background

2026-12-14 用户验证「窗口视图状态按项目分槽」通过后发现的两条症状（同一根因）：

1. 项目里同时有 Agent tab 与编辑器 file tab：从 Agent tab 切到 file tab，编辑器不在之前浏览的位置，
   光标也丢了。
2. 项目 A ↔ B 互切：编辑器内容位置同样丢失（效果同 1）。

### 当前机制与三处缺陷（静态定位，未动代码）

`FileViewer`（`src/features/editor/components/FileViewer.tsx`）一次性挂载当前 `tabKey` 的**全部**
file tab，非激活的用 `display: none` 保活；但：

- 当 group 的激活 tab 是 agent-chat 时，`PaneContent` 换成 `AgentChatTabView` ⇒ **整个 `FileViewer` 卸载**；
- 切项目时 `tabKey` 改变 ⇒ `FileViewer` 里换成另一项目的 tabs ⇒ 上一项目的编辑器全部卸载。

因此恢复只依赖模块级快照缓存 `src/shared/utils/editorViewState.ts`（键 `tabKey/tabId/variant`），
而这条链路有三处漏：

| 编号 | 位置 | 缺陷 |
|---|---|---|
| D1 | `useEditorViewSnapshot.ts` 卸载 cleanup 无条件 `saveEditorSnapshot()` | `display:none` 的元素 `scrollTop` 恒为 0 ⇒ 卸载那一刻同项目所有**非激活** file tab 把 `0` 写进快照，覆盖真实位置 |
| D2 | `viewStatePublisher.ts` 的 `publish` 在 `geometryChanged` / `viewportChanged` 也 `saveSnapshot()` | 隐藏编辑器收到几何更新同样写入 0（附带：`setCursorPosition` 也被隐藏编辑器打，状态栏光标串） |
| D3 | `useEditorViewSnapshot.ts` 的恢复在 `requestAnimationFrame` 里算 `maxScroll = scrollHeight - clientHeight` 再 `min(snap.scrollTop, maxScroll)` | 刚挂载那一帧 CodeMirror 未完成 measure ⇒ `maxScroll` 常为 0 ⇒ 恢复成 0，随后 `geometryChanged` 把这个 0 写回缓存锁死 |
| D4 | 快照 hook 不消费 `isActive`（`FileEditor` 已传入） | 隐藏 tab 挂载时本就无法测量；即使修好 D3，也必须在「变为可见 / 首次可测量」时补一次恢复 |

**为什么现有测试没拦住**：jsdom 的 `scrollHeight / clientHeight` 恒 0，`useEditorViewSnapshot.*.test.ts`
从未覆盖恢复路径（只有组字延后发布与 Rename 重绑）。

**仓库已有的正确先例**：`useNavigateGoal` 用 `view.requestMeasure({ read, write })` 做「就绪屏障」，
注释明确它「替代猜一帧够不够的 rAF 时间窗猜测」。恢复路径没跟上。

同族写法：`MarkdownScrollContainer.tsx:41`（`el.scrollTop = Math.min(snap.scrollTop, max)`）同类问题。

## Requirements

**R1 · 有布局盒才记录**
`scrollDOM.clientHeight > 0`（且元素仍 connected）才写快照；隐藏 / 未测量 / 已 detach 一律不写。
「`0` 不是滚动位置，是没有布局」—— D1 / D2 由这条判据统一收口。

**R2 · 就绪屏障才恢复**
恢复不再用 rAF 猜帧：经 `view.requestMeasure`（read/write 阶段）在测量完成后应用
`selection` + `scrollTop`；若此刻仍无布局盒（`scrollHeight === 0`），**不 clamp、不落盘**，挂起等待。

**R3 · 可见时补恢复**
`isActive`（或首次可测量）变为 true 时补一次挂起的恢复；恢复完成的闩锁不再由一次性 rAF 收尾。
隐藏期间发生的外部写入 / 几何变化都不得覆盖既有快照。

**R4 · 同项目多 file tab 与跨项目路径同样成立**
`FileViewer` 保活的隐藏 tab、Agent tab 切走再切回、A↔B 项目切换，三条路径都走同一机制。
不得靠「让 FileViewer 常驻」绕过（那会把所有 file tab 永远挂着，成本与内存都不对）。

**R5 · 同族滚动容器纳入判据**
`MarkdownScrollContainer`（variant `markdown` / `json`，JSON 预览复用它）、`SvgPreview`、
`InlineHtmlPreview` 三处都是同一形状（读 scrollTop 写快照 + rAF clamp 恢复），一并按「有布局才写 /
测量后恢复」判据处理（三处共性 → 抽共享 hook，见 design §3）。

**R6 · 现有行为不回退**
- 用户意图导航目标（`useNavigateGoal`）仍优先于快照恢复；
- 调试停点跟随（`useDebugStopReveal`）行为不变；
- Rename / Save As 不卸载视图、不写快照（既有重绑不变量）；
- 文件 reload（`resetEditorRestored`）后仍允许重放恢复。

## Constraints

- 纯前端，`features/editor` 为主；`shared/utils/editorViewState.ts` 保持模块级缓存（不进 store）。
- 不得引入「当前滚动位置进 store」这类高频写入（每键 / 每帧写 store = 重渲染风暴）。
- 快照键身份沿用 `(tabKey, tabId, variant)`（不要另造身份，红线 12 同源）。
- 依赖方向不得新增跨域直引（`shared` 不 import `features`）。

## Acceptance Criteria

- [ ] **A1（可见编辑器恢复）** 有布局的编辑器重挂载：快照里的 `selection` 与 `scrollTop` 正确复位；
  `scrollTop` 不得因 `scrollHeight` 尚未就绪而被 clamp 成 0。
- [ ] **A2（隐藏期间不写，变异验证必红）** 隐藏态（`clientHeight === 0`）的更新 / 卸载**不写**快照；
  把写守卫去掉，用例必须红。
- [ ] **A3（隐藏 tab 变可见补恢复）** 隐藏挂载的 file tab 在 `isActive` 变 true 后恢复自己的位置，
  且恢复后的写入不覆盖自己刚恢复的值。
- [ ] **A4（症状 1）** 模拟「Agent tab 激活（FileViewer 卸载）→ 切回 file tab」：位置与光标保持；
  同项目另一条 file tab 的快照未被清零。
- [ ] **A5（症状 2）** 项目 A 的 file tab 现场在切到 B 再切回 A 后保持。
- [ ] **A6（R6）** 现有 `useEditorViewSnapshot.*.test.ts`、`useNavigateGoal` / `useDebugStopReveal`
  相关测试全绿；Rename 重绑用例仍绿。
- [ ] **A7** `pnpm check:quick` 绿。

## Notes

- 诊断细节与代码位置见本文件 Background 表（D1–D4）。
- **明确不做**：D2 附带的「隐藏编辑器也会写 `useEditorStore.setCursorPosition`」不在本次范围
  （那是状态栏光标该看哪个 tab 的另一条规则；见 design §2.3）。
- 设计已定：`isActive` 只做**触发**（不参与「能否恢复」判断，判据统一是布局盒）；
  恢复用 `view.requestMeasure` 就绪屏障；共享 hook `useScrollPortSnapshot` 收口三处预览容器。
  详见 `design.md` / `implement.md`。
