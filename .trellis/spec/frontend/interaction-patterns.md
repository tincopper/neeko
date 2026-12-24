# 交互模式指南

> 本项目中复杂交互（拖拽、手势等）的实现模式。

---

## 概述

本项目使用 **@dnd-kit** 库实现拖拽排序。之前的自研 Pointer Events 方案因存在抖动和列表边缘无法落点的 bug，在 2026-06-02 被替换。

---

## 场景：项目列表拖拽排序（@dnd-kit，2026-06-02）

### 1. 背景

- HTML5 `draggable` + `onDragStart/onDragOver/onDrop` 在 Windows/Tauri 环境下与 `data-tauri-drag-region` 冲突。
- 自研 Pointer Events 方案存在：CSS transition 与 pointermove 冲突导致抖动；`document.elementsFromPoint` 在列表边缘返回 null 导致无法排序。
- 最终选择 `@dnd-kit`：hook-based API、内置 collision detection、无 DOM 查询、支持键盘/触摸。

### 2. 依赖

```
@dnd-kit/core       — DndContext, closestCenter, DragEndEvent
@dnd-kit/sortable   — SortableContext, useSortable, verticalListSortingStrategy
@dnd-kit/modifiers  — restrictToVerticalAxis, restrictToParentElement
@dnd-kit/utilities  — CSS.Transform.toString
```

### 3. 核心架构

```
┌───────────────────────────────────────────────────┐
│  DndContext (每个独立列表一个)                      │  ← 拖拽事件总线 + collision detection
│  modifiers: restrictToVerticalAxis,               │
│             restrictToParentElement               │
│  onDragEnd: (event) => handler(active.id, over.id)│
├───────────────────────────────────────────────────┤
│  SortableContext                                  │  ← 排序容器，声明 items 列表
│  items: projects.map(p => p.id)                   │
│  strategy: verticalListSortingStrategy            │
├───────────────────────────────────────────────────┤
│  useSortable({ id })                              │  ← 每个可排序项目卡片
│  返回: attributes, listeners, setNodeRef,         │
│        transform, transition, isDragging          │
└───────────────────────────────────────────────────┘
```

### 4. 每个独立排序区域有自己的 DndContext

| 区域 | DndContext 位置 | onDragEnd 处理器 |
|------|----------------|-----------------|
| Local 项目 | `ProjectsPanel.tsx` | `useLocalProjects.handleDragEnd(draggedId, targetId)` |
| WSL entry 内 | `RemoteItems.tsx > WSLItem` | `useWslProjects.handleWslDragEnd(entryId, draggedId, targetId)` |
| Remote entry 内 | `RemoteItems.tsx > RemoteItem` | `useRemoteProjects.handleRemoteDragEnd(entryId, draggedId, targetId)` |
| 左右 DockBar（**共用同一个**） | `DockBarDnd.tsx`（DockLayout 顶层） | `onMoveView(view, slot, index)` → `dockStore.moveView` |

跨 entry 拖拽不支持（每个 entry 独立的 DndContext 天然隔离）。

#### 偏差：左右两条 DockBar 必须共用**一个** DndContext

上表最后一行是本节的**有意例外**（2026-11-03 `11-03-dock-placement` P0）：

- 需求是「图标可从左栏拖到右栏」，而 **dnd-kit 不支持跨 `DndContext` 拖拽**。拆成两个 context
  的话，跨栏移动在构造上不可能 —— 不是难写，是库层面没有事件通路。
- 因此「一个排序区域」的判据不是「一块 DOM」，而是「一次排序操作能触及的 id 集合」：
  跨栏移动使左右两栏构成**同一个**排序语义区域。
- 落点解析保持纯粹：`resolveDropTarget(overId, slotViews)` 只把 id 翻译成 `(slot, index)`
  （栏容器 marker → 追加；某条图标 → 它所在栏 + 槽内下标）。**id 里不编码槽位** ——
  那样槽位就有了第二份表示，图标换边后还可能读到过期值。
- 不得再拆的理由反过来也成立：两个 context 各自只能看见自己那一栏的 droppable，
  `over` 永远是本栏元素（含本栏容器），于是「拖出去」只能被解释成「拖回本栏末尾」。

键盘等价操作不走 dnd 的 `KeyboardSensor`，而是在按钮上直接给 `Alt+←/→`
（`DockBarButton`）：`KeyboardSensor` 的激活键是 Space/Enter，与按钮自身的激活语义
叠在同一节点上就说不清该发生哪一件事（同 §4 上方「只接指针」的理由）。

#### 拖拽浮层与键盘焦点（2026-11-03 `11-03-dock-placement` P3a）

- **浮层内容由 app 构造，layout 只渲染注入的节点**：`DockBarEntry.preview`
  （`app/components/DockBarDragPreview`，图标来自 `app/dock/registry` 的 `dockPanelIcons`）。
  图标映射只存在于 app registry，而 `layout/` 禁止 import app（eslint 防火墙）——
  在 layout 里 import registry 会把「两栏共用 DndContext」的偏差变成一次分层破口。
  浮层状态（dragStart → 有内容；dragEnd / dragCancel → **无条件**清空，`over` 为 null 也清）
  在 `useDockBarDnd`，与 `useEditorDnd` 同构：jsdom 无法复现指针拖拽（无 rect / 无 pointer
  capture），只能直测 hook，内容本体另测。
- **键盘换边必须交接焦点**：换边后图标在**另一条栏**重新挂载，原 `<button>` 连同焦点一起被
  卸载 → 焦点掉到 `body`，连按两次方向键就再也对不上目标。交接是模块级**单次消费**
  （`app/hooks/dockBarFocusHandoff.ts` 的 `setPendingFocus` / `consumePendingFocus`，手法同
  `useFileDrop` 的 `pendingDrag`），**只由键盘端口写入**（`useDockBarMove().moveViewByKeyboard`）
  ——鼠标拖拽抢焦点会把用户位置塞到别处。`Alt+←/→` 的判据与 `aria-keyshortcuts` 文案同出
  一张表 `DOCK_BAR_MOVE_BINDINGS`，不得手写第二份。

### 5. 可排序卡片组件契约

```tsx
// ProjectItem.tsx / ConnectionProjectCard.tsx
const {
  attributes,  // aria 属性
  listeners,   // pointer/keyboard event handlers
  setNodeRef,  // DOM ref 绑定
  transform,   // 当前拖拽 transform
  transition,  // CSS transition string
  isDragging,  // 是否正在被拖拽
} = useSortable({ id: project.id });

const style = {
  transform: CSS.Transform.toString(transform),
  transition: transition ?? undefined,
};

return (
  <div
    ref={setNodeRef}
    style={style}
    className={cn(
      "relative mb-0.5 rounded-md overflow-visible",
      isDragging && "opacity-50 scale-[1.02] shadow-lg shadow-black/20 z-50",
      !isDragging && "cursor-grab",
    )}
    {...attributes}
    {...listeners}
  >
    {/* 卡片内容 */}
  </div>
);
```

### 6. 域 Hook 排序算法

本地、WSL、SSH 远程的排序逻辑结构一致：

```ts
function handleDragEnd(draggedId: string, targetId: string) {
  if (draggedId === targetId) return;
  const draggedIndex = items.findIndex(i => i.id === draggedId);
  const targetIndex = items.findIndex(i => i.id === targetId);
  if (draggedIndex < 0 || targetIndex < 0) return;

  const newItems = [...items];
  const [dragged] = newItems.splice(draggedIndex, 1);
  newItems.splice(targetIndex, 0, dragged);
  // persist...
}
```

**WSL/SSH 特殊行为**：
- 拖拽范围限定在同一 entryId 内（独立 DndContext 保证）
- 持久化通过 `saveSession` 而非 `reorderProjects` API

### 7. Tests Required

| 测试目标 | 断言点 |
|---------|--------|
| `handleDragEnd`（本地） | 正常排序；同位置不操作；持久化 `reorder_projects` 被调用 |
| `handleWslDragEnd` | 同 entryId 内排序；`saveSession` 被调用 |
| `handleRemoteDragEnd` | 同 entryId 内排序；`saveSession` 被调用 |

### 8. Anti-patterns

#### ❌ 使用 HTML5 Drag API（Windows/Tauri 冲突）

```tsx
// 不要这样做
<div draggable onDragStart={...} onDragOver={...} onDrop={...} />
```

#### ❌ 自实现 Pointer Events 拖拽

```tsx
// 不要这样做 — 已被替换
// document.elementsFromPoint + setPointerCapture + manual transform
```

#### ❌ 在 DndContext.onDragEnd 中做复杂逻辑

```tsx
// 不要这样做
onDragEnd={(event) => {
  // 复杂的 splice + API call + state update
}}
```

应将排序逻辑封装在域 hook 中，DndContext 只负责提取 `active.id` / `over.id` 并调用 handler。

## 网络操作超时模式

所有 git 网络操作（push/pull/fetch）必须使用 `withTimeout` 包装，防止后端阻塞时 UI 永久挂死：

```typescript
import { withTimeout } from '@/shared/utils/withTimeout';

// 网络操作：60 秒超时
await withTimeout(commands.push(false), 60_000, 'push');
await withTimeout(commands.pull(), 60_000, 'pull');

// 本地操作：30 秒超时
await withTimeout(commands.commitFiles(files, message), 30_000, 'commit');
```

当前已覆盖的网络操作路径（需保持同步）：

| 触发路径 | 文件 | push | pull | fetch |
|---------|------|------|------|-------|
| Git Control → Changes | `GitCommitPanel.tsx`（由 `GitControlPanel` 挂载） | ✅ | ✅ | ✅ |
| CommitDialog | `CommitDialog.tsx` | ✅ | ✅ | - |
| ProjectsPanel 右键 | `ProjectsPanel.tsx` | ✅ | ✅ | - |

---

## 键盘快捷键按 Tab 域限定

### 背景

合并后 Dock 面板（如 GitControlPanel）包含多个 Tab，各 Tab 有各自的键盘快捷键。需要在全局 `keydown` 监听中根据当前激活 Tab 做域限定，防止快捷键跨 Tab 误触。

### 模式

```tsx
const handleKeyDown = useCallback((e: KeyboardEvent) => {
  // 1. 让出非当前 Tab
  if (tab !== 'history') return;

  // 2. contentEditable / input guard
  const target = e.target as HTMLElement;
  if (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
    return;
  }

  // 3. 快捷键处理
  switch (e.key) {
    case 'c': handleCopyDiff(...); break;
    case 'k': handleMoveUp(); break;
    case 'j': handleMoveDown(); break;
  }
}, [tab, ...]);
```

### 规则

1. **第一道关卡**：`tab !== 'xxx'` return，非当前 Tab 直接放行
2. **第二道关卡**：`contentEditable / INPUT / TEXTAREA` 守卫，防止编辑器内触发热键
3. **依赖数组包含 `tab`**：确保 `keydown` 回调能感知 Tab 切换
4. **顶层解绑**：Wrapper 的 `useEffect` 返回 `removeEventListener` 清理

### 反模式

❌ 非当前 Tab 的子组件依然绑定全局 `keydown` 监听：

```tsx
// Changes tab 下 GitLogPanel 依然监听 J/K → 按键被误吞
```

❌ 缺少 contentEditable 守卫：

```tsx
// 用户在 commit message 输入框按 'j' → 触发了 GitLog 光标移动
```

---

## 终端 IME 输入：精确抑制 compositionend 后的 onData

### 背景

xterm.js 的 `onData` 与浏览器 `compositionend` 存在时序问题。如果 `compositionend` 后**无条件抑制下一个 `onData`**，按空格确认 IME 候选时，紧随其后的空格 `onData(' ')` 会被吞掉，表现为终端里空格键失效。

### 正确做法

记录 `compositionPendingText`，仅抑制内容与 pending text 完全相同的 `onData`。

```ts
let compositionPendingText: string | null = null;

compositionStartHandler = () => {
  composing = true;
  compositionPendingText = null;
};

compositionEndHandler = (e: CompositionEvent) => {
  composing = false;
  const text = e.data;
  if (text) {
    compositionPendingText = text;
    sendInput(text);
  }
};

term.onData((data) => {
  if (composing) return;

  if (compositionPendingText !== null) {
    if (data === compositionPendingText) {
      compositionPendingText = null;
      return;
    }
    compositionPendingText = null;
  }

  sendInput(data);
});
```

### 错误做法

```ts
// 不要这样做 —— 会吞掉 IME 确认后紧随的空格
suppressNextOnData = true;
setTimeout(() => {
  suppressNextOnData = false;
}, 0);
```

### 测试断言

| 场景 | 期望行为 |
|------|---------|
| 普通空格 `onData(' ')` | 正常转发到 PTY |
| `compositionend('中')` 后 `onData(' ')` | 空格正常转发，不被抑制 |
| `compositionend('中')` 后 `onData('中')` | 被抑制，避免重复发送 |

---

## WKWebView 拼音缓冲区空格剥离（2026-08-07）

### 背景

macOS WKWebView（Tauri WebView）中，中文拼音输入法在组字中输入 `haihao` 后按中英文切换键放弃组字时，WebKit 会把未确认的拼音缓冲区以**分词空格**形式提交（`hai hao`）。原生 macOS app 走 `NSTextInputClient` 会自动去空格，WebView 不会，导致终端显示 `hai hao`。实现位于 `terminalInput.ts`。

### 正确做法

判定「被放弃的拼音缓冲区」（纯 ASCII 可打印 + 含空格 + 去空格后非空），对 `compositionend` 与 `onData` 两路径剥离空格发送；`compositionPendingText` 仍记录**原始带空格文本**，使 xterm 随后发出的 `onData('hai hao')` 被既有去重逻辑拦截。

```ts
/** 真实 CJK 提交含非 ASCII 字符，不匹配；正常单字符空格（' '）不匹配；
 *  全角空格（\u3000）兼容：部分 WebView 平台可能以全角空格做分词分隔。 */
export function isAbandonedImeAsciiBuffer(data: string): boolean {
  return /^[\x21-\x7e \u3000]+$/.test(data) && /[ \u3000]/.test(data) && data.trim() !== '';
}
export function stripImeSegmentationSpaces(data: string): string {
  return data.replace(/\s+/g, '');
}
```

### 反模式

❌ **无条件剥离空格**：xterm 会把**粘贴文本整段**通过 `onData` 发出（shell 未启用 bracketed paste 时），`git commit -m "hello world"` 会被误判为 abandoned buffer 而剥离成 `gitcommit-m"helloworld"`，破坏终端最常用操作。

修复：capture 阶段 `paste` 事件置标记（仅当 `event.target === textarea`，避免多终端共享 document 监听互相污染），`onData` 消费该标记时原样转发；`dispose` 移除监听。该标记为单次消费，组字中粘贴的极端情况会残留为「本次不剥离」，仅退化为不修复，不破坏正确性。

### 测试断言

| 场景 | 期望行为 |
|------|---------|
| `compositionend('hai hao')` | `sendInput('haihao')`（空格剥离） |
| 剥离后紧随 `onData('hai hao')` | 被去重，不重复发送 |
| 无 compositionend，`onData('hai hao')` | `sendInput('haihao')` |
| 粘贴 `git commit -m "hello world"` 后 `onData(同串)` | 原样转发，不剥离 |
| 其他终端的 paste 事件 | 不影响本终端拼音剥离 |
| 中文 `'中'` / 纯空格 `' '` / 空串 | 不匹配 abandoned buffer，不受影响 |
| 全角空格分隔 `'hai\u3000hao'` | 判定命中，剥离为 `'haihao'` |

### 共享工具与跨宿主扩展（2026-08-07）

同一 WebView 级行为影响 **所有文本输入**（终端 textarea、CodeMirror contenteditable、普通 input/textarea）。判定与剥离函数已抽为共享模块，供三类宿主复用：

**`src/shared/utils/ime.ts`**（单一事实源）：
```ts
export function isAbandonedImeAsciiBuffer(data: string): boolean;
export function stripImeSegmentationSpaces(data: string): string;
```
`terminalInput.ts` 改为 `import` + 本地 `export { ... }`（re-export 保持测试对 `'../terminalInput'` 的 import 兼容）。

**平台行为（三端一致性）**：该修复面向 WKWebView 系（macOS 与 Linux WebKitGTK，均可能产生半角/全角分词空格）。Windows WebView2 无此行为，但判定正则只匹配「纯 ASCII 可打印 + 半角/全角空格」，正常中文、单空格、空串均不命中，误伤面为零，无需平台门控。

**CodeMirror 扩展 `imeSpaceGuard()`（`src/shared/utils/codemirrorIme.ts`）**：
- 挂到 `EditorView.domEventHandlers` 的 `compositionend`。**签名是 `(event, view)`**（不是 `(view, e)`）。
- compositionend 派发时从光标 head 回退 `data.length`，核对 `view.state.doc.sliceString(from, head) === data` 才替换为剥离版本；不匹配跳过（防误伤光标处恰好相同的既有文本）。
- **时序坑**：`@codemirror/view` 内部 `observers.compositionend` 先执行且**只调度异步 flush**（不读 DOM），因此 handler 同步阶段 `view.state` 可能尚未包含 `data`。实现须先同步 `tryFix()`，失败则 `queueMicrotask` 延迟重试一次（在 flush 之后）；`tryFix` 内 try-catch 防御 view 销毁。
- 接入点：`FileViewer.tsx`、`MarkdownEditor.tsx` 的 `extensions` useMemo；必须放在 useMemo 内（保持扩展引用稳定）。

**通用 hook `useImeSpaceGuard<T>`（`src/shared/hooks/useImeSpaceGuard.ts`）**：
- 返回 `onCompositionEnd`，挂到 input/textarea 上。命中 abandoned buffer 时以 `selectionStart` 为锚点回退 `data.length` 定位（IME 提交总是发生在光标处，与 CodeMirror 端 head 回退保持一致；**禁止用 `lastIndexOf`**——值中已存在的相同文本会导致修错位置），核对原文一致后替换 DOM value，再 `dispatchEvent(new InputEvent('input', { bubbles: true }))` 驱动 React 受控组件 `onChange` 同步 state（React onChange 监听冒泡的 input 事件）。
- 接入约定：`ui/Input.tsx` 的 Input/Textarea 已内置（guard 先、父级 `onCompositionEnd` 后）。其他 raw textarea（Git commit、PR 评论、LSP 配置、MCP/Prompt 编辑等）逐个合并 guard 回调。

### 扩展反模式

❌ **假定 compositionend 时 CodeMirror 文档已包含 `data`**：真实 WKWebView 时序下内部 observers 尚未 flush，同步核对必失败，guard 静默失效。测试若预先构造「doc 已含 data」会恰好绕过该时序而假绿。

❌ **为 CodeMirror 或 input 无条件剥离空格**：与终端一致，必须先用 `isAbandonedImeAsciiBuffer` 前置过滤（中文、单空格、空串、粘贴含空格文本均不命中），否则破坏正常输入。

---

### 9. Modifiers 说明

- `restrictToVerticalAxis`：锁定垂直轴，防止水平漂移
- `restrictToParentElement`：限制拖拽范围在父容器内，防止拖出可见区域

---

## editor TabItem：关闭按钮 pointer 隔离

### 背景

`TabItem` 根 div 同时挂载 dnd-kit `listeners`（拖拽排序）与关闭按钮 `×`（子元素）。`PointerSensor` 的 `activationConstraint: { distance: 5 }` 只控制何时开始拖拽，但 `×` 上的 pointerdown 仍会冒泡到父 div 被 PointerSensor 捕获。用户在 `×` 上轻微移动（≥5px）会触发拖拽重排而非关闭，体感为「关错了 / 没关成」。

### 正确做法

在关闭按钮 `×` 上 `onPointerDown` 阻止冒泡，让 dnd-kit 忽略关闭按钮的指针按下：

```tsx
<button
  onPointerDown={(e) => e.stopPropagation()}  // 阻断 dnd-kit 捕获
  onClick={handleClose}
  title="Close tab"
>
  ×
</button>
```

`handleClose` 的 `e.stopPropagation()` 只在 click 阶段生效，dnd-kit 在 pointerdown 阶段就开始监听，所以必须额外阻断 pointerdown。

### 反模式

❌ 只在 `onClick` stopPropagation，不处理 pointerdown -- `×` 上轻微移动仍触发拖拽，关闭被劫持。

### 泛型化 + renderLeading 多态

`TabItem` 泛型化为 `<T extends TabLike>`（`{ id; title }`）纯展示组件，editor 特有的图标/状态点逻辑通过 `renderLeading?: (tab) => ReactNode` 注入（editor 用 `renderEditorTabLeading`）。`React.memo` 通过 `as unknown as typeof TabItem` 保留泛型签名。

### 测试断言

| 场景 | 期望行为 |
|------|---------|
| reorderable 模式下点 `×` | `onClose` 被调用，不触发拖拽 |
| `×` 上 pointerdown 后移动 | 不触发 reorder |

---
## 文件/目录拖拽到输入框（HTML5 dragend + 身份仲裁双目标，2026-10-13 重写）

### 1. 背景

文件树中的节点（文件 + 目录）支持拖拽到输入框：松开后将被拖拽的路径粘贴到目标输入框。与 dnd-kit 拖拽排序不同，此场景使用原生 HTML5 `draggable` + `dragend` 事件（不冲突、无需 `preventDefault`、保证 fire）。

> **本节为何重写**：原版（2026-08-17）描述的「焦点在文本元素 ⇒ 判定为 agent 输入」这条启发式
> 已被实测证伪并删除，且 `INSERT_TO_AGENT_INPUT_EVENT` 已整体退出（决议 Q5=A）。
> 留着它 = 文档与实现相反，读者会照抄一个静默失效的形态。旧组件名也写错了
> （组件实为 `features/file/components/FileTreeRow.tsx`）。

### 2. 核心架构

```
┌─────────────────────────────────────────────────────────────┐
│  FileTreeRow.tsx                                             │
│  draggable={!!projectId}  onDragStart → setDragFile(path, projectId)
│  （文件 + 目录均触发，is_dir 不门控）                          │
└──────────────────────┬──────────────────────────────────────┘
                       │ 模块级 pendingDrag: { path, projectId }
                       ▼
┌─────────────────────────────────────────────────────────────┐
│  useFileDrop hook（ProjectView 顶层挂载一次）                 │
│  document.addEventListener('dragend', handleDragEnd)         │
│                                                              │
│  session = activeWorkspaceSession(projectId)   ← 身份唯一来源 │
│  Priority 1: insertToSessionAgent(session, text)             │
│              （agent-chat/api/insertToSessionAgent.ts 编排）   │
│              ├ agent-chat composer（已登记在注册表）          │
│              └ 降级 Agent CLI 终端 tab（terminal + agentId）   │
│  Priority 2: insertToSessionTerminal(session, text)          │
│              └ 本 session 前台终端（无前台则视觉序（布局 tabIds）首个）│
└─────────────────────────────────────────────────────────────┘
```

### 3. 设计要点

1. **`dragend` 而非 `drop`**：`dragend` 保证在源元素上 fire（无论落点在哪），无需 `preventDefault`，无 `data-tauri-drag-region` 冲突。
2. **模块级 `pendingDrag`**：`setDragFile` 写入、`handleDragEnd` 消费并清零，天然配对。
3. **仲裁走身份，不走焦点**：目标由 `terminalRouting` 的唯一前台仲裁给出（决议 R1/Q2），
   与「此刻哪个元素有焦点」无关。
   **「前台」的唯一权威是布局**（2026-10-15 单源化）：`tabs[key].activeTabId` 与 `Tab.order`
   两个字段已**删除**；前台 = `editorLayout[key].groups[activeGroupId].activeTabId`，顺序 = 各组的
   `tabIds`。二者的唯一派生点是 `src/shared/store/editorTabSelectors.ts`
   （`selectActiveTabId` / `selectOrderedTabs`）。
   历史缺陷：分屏迁移与换 pane 只改布局而不更新那两个投影时，编辑器高亮与仲裁对「前台」给出
   两个答案 —— **分屏后拖文件总落到上一个 pane 的输入框**（回归用例见 `editorStore.test.ts`）。
   删字段后该缺陷在**编译期**不可再表示。
4. **路径格式化**：统一 `path + ' '`（尾部空格，方便继续输入），不自动提交（无 `\r`），不额外加引号/转义。

### 4. 组件契约

```tsx
// FileTreeRow.tsx —— 文件 + 目录均可拖动，is_dir 不门控
const handleDragStart = useCallback(
  (e: React.DragEvent) => {
    if (!projectId) return;            // 仅 projectId 缺失时阻止
    e.dataTransfer.effectAllowed = 'copy';
    setDragFile(node.path, projectId);
  },
  [projectId, node],                    // 依赖不含 node.is_dir
);

// <div draggable={!!projectId} onDragStart={handleDragStart} … />
```

```ts
// useFileDrop.ts —— 两个分支都走唯一仲裁，不再有代理判据
export function useFileDrop(): void {
  useEffect(() => {
    const handleDragEnd = () => {
      if (!pendingDrag) return;
      const { path, projectId } = pendingDrag;
      pendingDrag = null;

      const session = activeWorkspaceSession(projectId);
      const text = path + ' ';

      // Priority 1: agent 目标（composer 优先 → 降级 Agent CLI 终端）
      // Priority 2: 本 session 的前台终端
      if (insertToSessionAgent(session, text).ok) return;
      insertToSessionTerminal(session, text);
    };

    document.addEventListener('dragend', handleDragEnd);
    return () => document.removeEventListener('dragend', handleDragEnd);
  }, []);
}
```

### 5. 反模式

#### ❌ 用「焦点在文本元素」判定 agent 输入（已删除的缺陷）

```ts
// 不要这样做 —— 该判据在终端聚焦时恒为 true
const activeEl = document.activeElement;
if (activeEl && isTextInputElement(activeEl)) { /* 投给 agent */ }
```

xterm 的输入载体本身就是 `<textarea class="xterm-helper-textarea">`（且 attach 时调
`entry.term.focus()`），所以「焦点在 textarea」**不能区分 agent composer 与终端**。
旧实现据此分流，结果是文本被投给一个零监听者的 DOM 事件后丢弃 —— 拖到 agent 输入与拖到
终端**两端都是静默 no-op**，Priority 2 在最主要的场景下永不执行。

#### ❌ 用 DOM CustomEvent 做「必须知道成败」的投递

```ts
// 不要这样做 —— dispatchEvent 的返回值只表示「有无 preventDefault」，不表示「有无接收者」
window.dispatchEvent(new CustomEvent(SOME_INSERT_EVENT, { detail: { text } }));
```

需要「有人接住了吗」就用身份注册表（`agent-chat/api/agentInputRegistry.ts`，与
`editor/api/aiActionRegistry.ts` / `editorViews.ts` 同构：身份键 + handler + 引用计数卸载 +
未命中返回 false）。`INSERT_TO_AGENT_INPUT_EVENT` 有三个派发点、**全历史零个监听者**
（`git log --all -S"addEventListener(INSERT_TO_AGENT_INPUT_EVENT"` → 0 条），
而派发方判的是「函数存在吗」（恒真），于是连 clipboard 兜底都进不去。
护栏 A4 拦「声明了没人听的 `neeko:*` 事件」，护栏本体见
`tools/guards/checks/check_terminal_foreground_arbitration.py`。

#### ❌ 用 `drop` / `onDrop` 替代 `dragend`

```tsx
// 不要这样做 — drop 在源元素上不 fire（落点不在同一元素时丢失事件）
<div onDrop={handleDrop} onDragOver={(e) => e.preventDefault()} />
```

#### ❌ 在 handleDragStart 中区分文件/目录

```ts
// 不要这样做 — 目录与文件应同等对待
if (node.is_dir) return;
```

路径是 opaque 字符串，终端与 composer 对文件/目录路径的处理一致（无需 shell 转义，直接写 PTY / 插入文本）。

#### ❌ 在消费侧自己找「首个终端」

```ts
// 不要这样做 — 这是同一问题的第二套实现（护栏 A1/A2 会拦）
const tabs = useEditorStore.getState().tabs[session.key];
const target = tabs.tabs.find((t) => t.data.kind === 'terminal');
```

一律走 `foregroundTerminalTab` / `foregroundAgentCliTab`（视觉序（布局 `tabIds`），唯一实现处）。

#### ❌ 路径加引号或尾部斜杠

```ts
// 不要这样做 — 破坏用户连续输入
insertToSessionTerminal(session, `"${path}" `);  // 多余引号
insertToSessionTerminal(session, `${path}/`);    // 多余斜杠（目录）
```

### 6. 测试断言

| 场景 | 期望行为 |
|------|---------|
| 文件 / 目录节点 `draggable` 属性 | `"true"`（projectId 非空时；两者一致） |
| 拖拽目录 → `setDragFile` | `setDragFile('src', projectId)` |
| `projectId` 为空 | 节点 `draggable="false"`，不触发 `setDragFile` |
| agent 目标命中（composer 或 Agent CLI） | `insertToSessionAgent` 返回 ok → **不调**终端分支 |
| agent 目标不可用 | 落 `insertToSessionTerminal`（同 session 前台终端） |
| **终端正被聚焦**（xterm helper textarea） | 终端分支**仍然执行**（反证 `isTextInputElement` 已删） |
| 普通 textarea 聚焦（commit message 等） | 不劫持：按 agent → terminal 顺序仲裁 |
| 两分支收到的身份 | 同一个 `activeWorkspaceSession(projectId)` 对象（非各算一遍等价键） |
| 文本形态 | `path + ' '`，无引号 / 无尾斜杠 / 无 `\r` |
| 无 pendingDrag / 第二次 dragend | 不重复投递 |
| hook 卸载后 dragend | 不响应（监听器已摘） |

对应文件：`src/features/file/hooks/__tests__/useFileDrop.test.ts`（编排与生命周期）、
`src/features/file/components/__tests__/FilesPanel.test.tsx`（`draggable` 与 `setDragFile`）、
`src/features/terminal/components/__tests__/terminalRouting.test.ts`（仲裁 + 编排降级链）、
`src/features/agent-chat/api/__tests__/agentInputRegistry.test.ts`（注册表显式成败）。

## Composer 补全弹层与 chip token（Tiptap，2026-10-24 重写）

> **本节在 `10-24-composer-token-editor` 后重写。** 旧形态（textarea + 镜像高亮层 +
> `handleKeyDown → boolean` 自研消费契约）已被 Tiptap 富文本 composer 取代：
> 触发、过滤、键盘导航、chip 插入全部交给 `@tiptap/suggestion` 与 ProseMirror 事务。
> 保留下面的「历史形态」一小段，只作为**其他 textarea 场景**的通用思路参考 ——
> 不要照抄进 agent chat composer。

### 1. 为什么换编辑器（原理性上限，不是偏好）

textarea 里不可能内嵌 DOM 元素，所以「带图标、可整块删、类型化配色」的 chip 只能靠
**镜像层**模拟：textarea 文字透明 + 同排版 div 逐字渲染。该架构有两个死结：

1. **逐像素对齐**：镜像必须与透明文字完全同排版，因此 chip 内不能有任何宽度差异
   （图标一放，token 之后全部错位）—— 视觉上限就是「彩色文字」。
2. **WebKit IME**：透明 textarea 的 CJK 组合文本在 WKWebView 下会腐坏（实测豆腐块 /
   乱码），需要 `-webkit-text-fill-color` + 组合期重同步 + 镜像 `visibility` 三层加固。

换 contenteditable 后两条都消失：chip 是真实节点，组合文本由 ProseMirror 的
DOM observer 直接观察。**这是删掉一层易腐中间层，不是新增一层。**

### 2. 结构（含 chip 种类的单一事实源）

```
composer/editorSchema.ts    两套 Mention 实例（CommandChip / FileChip）+ docToPromptText
composer/suggestionWiring.ts  Suggestion × 2（'/' 与 '@'）+ 能力位门 + chip 插入
composer/PalettePopup.tsx     ComposerPalette 的 suggestion 桥接（高亮状态）
composer/RichComposer.tsx     EditorProvider + 键盘/草稿/空态投影
composer/editorRegistry.ts    (tabKey, tabId) → Editor，「外部投递」的唯一落地点
composer/submitComposer.ts    Enter 与发送按钮的**单一**提交实现
composer/ChipView.tsx         chip 的 node view（图标 + 类型化配色 pill）
composer/chipSpec.ts          **chip 种类的单一事实源**（触发符 · 节点名 · 序列化）
```

**新增一种 chip 只改一处**（`CHIP_SPECS` 加一条）。表里涵盖：触发符、ProseMirror
节点名、**属性定义**（HTML 往返自动生成）、HTML 类名、纯文本展示、chip 序列化、
以及「这个 chip 是否进 `files`」（`filePathAttr`）。`editorSchema` 按表**循环装配**
扩展（无逐条手写块），`suggestionWiring` 按 `kind` 索引 PluginKey 与数据源。

> 这是本任务自查时修掉的真实缺陷，两轮：
> 第一轮发现 `'/'` 与 `'@'` 在 **7 处**硬编码（两处 `char:`、`insertChip` 三元、
> `createPaletteRender` 的 kind 反推、字面量联合）；第二轮发现**收表只收了一半**
> —— 节点定义（属性 schema + renderHTML）与扩展数组仍逐条手写，`docToRequestFiles`
> 里还硬编码 `'fileChip'` / `'path'`。补全后判据才真正成立：
> **新增 chip 不应修改 `chipSpec.ts` 之外的任何 switch / 三元 / 手写扩展条目**。

**表必须自洽**（第三轮自查补的）：`attrs` 声明属性 schema（未声明的属性会被
ProseMirror 丢弃），`attrsOf` 负责插入时写值。两者一旦分家，坏法极隐蔽——曾有
`attrsOf` 多产出一个未声明的 `label`，于是所有 `?? attrs.label` 兜底**永不可达**
（读起来像有兜底，实际是死代码）。`chipSpec.test.ts` 用双向断言钉住
（不得多产、不得少产），并钉住「声明了 `filePathAttr` 就必须真的声明该属性」。

**序列化 ≠ 展示**：`displayText` 给人看（文件 chip 显示文件名），`toPromptText`
给 agent 看（必须是完整 `@path`，pi 才能定位）。两者不同源是**有意的**，不要
「统一」成同一个函数。

**分层**：`chipSpec` 不 import React / Tiptap 运行时；`editorSchema` 是纯 schema +
序列化层（`docToPromptText` / `docToRequestFiles` 可在 node 环境单测），
**不 import `ChipView`** —— chip 的 React node view 由装配点（`RichComposer`）
经 `buildComposerExtensions({ nodeViews })` 注入。把 React 拉进 schema 层会让
「序列化契约」的测试被迫跑在 jsdom + 图标生态里。

**schema 故意窄**：只有段落 / 文本 / 两种 chip，不引入加粗、标题、代码块。schema 越窄，
IME 与序列化的暴露面越小。

### 3b. 空内容判据必须唯一（`isComposerEmpty`）

「有没有内容」有两个消费点：发送前校验、发送按钮禁用。它们曾用**不同判据**——
按钮用 `editor.isEmpty`（ProseMirror 语义：有文本节点即非空），发送用
`promptText.trim()`——于是**只输入空格时按钮可点、点了什么都不发生**。

现在唯一实现是 `submitComposer.ts::isComposerEmpty(doc)`（取序列化后 trim），
按钮经 `onEmptyChange` 只做投影。

**测试分层的教训**：ChatComposer 层只拿到一个布尔，把判据换回 `editor.isEmpty`
那边用例**仍然绿**（实测）。有判别力的位置是判据本身 —— `submitComposer.test.ts`
直测 `isComposerEmpty`（空格 / 换行 / tab 算空，chip 算内容，且与
`docToPromptText` 逐例一致）。**别在只拿得到结果的层去测判据的对错。**

### 3c. 测试里程序化插入必须带 `emitUpdate: true`

Tiptap 的 `editor.commands.insertContent(text)` 程序化调用**默认不发 `update`
事件**（只有真实用户输入才发），而草稿持久化与 `onEmptyChange` 都挂在 `update` 上。
测试辅助里漏掉它 → 用例看到「什么都没发生」→ 假绿。

```ts
function typeText(editor: Editor, text: string) {
  editor.commands.insertContent(text, { emitUpdate: true }); // 必须
}
```

### 3. 序列化契约（pi 展开依赖，golden 锁死）

`docToPromptText(doc)` 是纯函数：命令 chip → `/name `，文件 chip → `@path `，
chip 自带**尾随空格**（因此插入 chip 时不要再插文本空格，否则双空格破坏形状）。
`editorSchema.test.ts` 用 golden 覆盖混排 / 相邻 chip / 末尾 chip / CJK + 路径分隔符 /
空文档。**任何改变该形状的改动都必须同时确认 pi 仍能展开命令。**

### 4. 受控回环：单向闸门

Tiptap 是非受控编辑器，而草稿的真相在 tab data 的 `composerDoc`。规则只有一条：
**`setContent` 只发生在「编辑器实例创建后恢复本 tab 草稿」这一次**（按实例身份判定，
StrictMode 重挂载下新实例各自恢复一次）；`onUpdate` → `mergeTabData({ composerDoc })`
**只出不进** —— store 回流永不回写编辑器，死循环在结构上不可达。

护栏：`RichComposer.test.tsx` 断言「恢复之后 `setContent` 全程调用次数 = 1」；
`composerWiring.test.ts` 断言 update handler 体内不出现 `setContent`。
变异验证：把 `setContent` 放进 update 处理器 → 回环用例立刻红。

### 4b. 附件：**一份表示**，`files` 是文档的投影（B 方案）

文件附件曾有第二份 state（`useChatAttachments.attachments`）：`@` 提及与附件按钮
都往里写。它与编辑器文档**没有任何同步** —— 用户退格删掉 `@path` chip 后，附件仍在
上方 chips 区，且照样随消息的 `files` 字段发出去（「以为移除了、实际没有」）。

现在文件只有一份表示：

| 入口 | 落到哪 |
| --- | --- |
| `@` 提及 | 编辑器 `fileChip` |
| 「Attach files」按钮 | `insertIntoComposer(tabKey, tabId, '@' + path)` —— **同一条路径** |
| 文件拖拽 | 同上（`insertIntoComposer`） |

请求的 `files` 由 `editorSchema.ts::docToRequestFiles(doc)` 投影得出（首现顺序去重）。
不变量：**chip 在文档里存在 ⇔ 该文件随消息发送**。护栏杆位：

- `editorSchema.test.ts` 的「files 是文档的投影」组（顺序 / 同名不同目录 / 去重 /
  **删 chip 即不再发送** / 空文档）
- `composerWiring.test.ts` 的「route the file picker through the editor」用例：
  视图层不得再出现 `addAttachment` / `fileCount`，`handleSend` 不得再用 `toRequestFiles`

`useChatAttachments` 因此只剩 skill 槽（skill 无文本表示，不能进文档），
且**只暴露 `skillCount` / `toRequestSkills`** —— `attachments` / `remove` 曾留在
出口但已无消费方（死接口），一并删除。**注意**：
当前没有 skill 附件生产者（无 `addSkill` 调用点），`skills` 恒为空 —— 那是后续
接 skill 选择器的任务，不要因为「反正恒空」把它删掉（后端 `ContextManifest.skills`
契约仍在）。

> 判据（可推广）：**同一事实的第二份表示只要无法与真相同步，就一定会分叉。**
> 这里真相是「用户在输入框里看得见、删得掉的东西」= 编辑器文档；任何绕过它的
> 附属 state 都是 bug 温床，而不是便利。

### 5. 外部投递走编辑器实例，不走 state

「往输入框塞文本」（文件拖拽、prompts 面板）在受控时代是 `setInput(...)`；换成非受控
编辑器后这条路**静默失效**（state 变了但编辑器不动）—— 正是本仓「函数存在但什么都不做」
的经典形态。正确做法：`editorRegistry` 按 `(tabKey, tabId)` 登记编辑器实例，
`insertIntoComposer` 命中则插入、未命中返回 `false` 让调用方降级（clipboard + toast）。
`composerWiring.test.ts` 钉住 `useAgentInputRegistration` 不再出现 `setInput`。

### 6. 能力位门控落在 `shouldShow`，不是条件注册扩展

`SessionStart.capabilities.commands` 为 false 时 `/` 不激活。实现是 suggestion 的
`shouldShow: () => pickSource() !== null`（运行时门），**不是**"把 slash chip 扩展
从 extensions 数组里拿掉"：能力位可能在 tab 挂载后才翻转（会话握手时序），条件注册会让
extensions 身份漂移 → 编辑器重建 → 打破上面那条 setContent=1 的单向闸门。

语义等价：位为 false 时 `items` 不被问、弹层不渲染；IPC 查询侧的门在
`useAgentCommands`（`enabled=false` 连查询都不发）。**禁止前端硬编码命令清单**
（护栏：`paletteSources.test.ts` 的 AC2 用例）。

### 6b. 弹层：分组 + 图标 + 多词搜索

弹层按**分组**渲染（`Skills / Commands / Extensions / Files`），每组带图标、标题与
计数；组顺序由 `PALETTE_GROUP_ORDER` 决定（不依赖数据到达顺序）。`highlight` 始终是
**扁平下标**（与 suggestion 引擎的 item 数组同序）—— 分组只改渲染结构，不改下标语义，
否则引擎选中与视觉高亮会分叉。

| 关注点 | 落点 |
| --- | --- |
| 分组归一 | `groupOfSource`：`prompt→command`、`skill→skill`、`extension→extension`、其余 `other` |
| 搜索 | `searchPaletteItems`：**按空格分词的每个 token 都必须命中**，不是整串子串 |
| 排序 | 命中 `label` 前缀的排前，其余保持数据源原序（不做模糊打分，顺序可解释） |
| 滚动 | 高亮行 `scrollIntoView({block:'nearest'})`（引擎只改下标，滚动是渲染层的职责） |
| 类型 | `PaletteKind` **就是** `chipSpec.ChipKind`（同一条轴）—— 不再有第二个同形类型 |
| 吸顶 | 分组标题 `position: sticky`，长列表滚动时始终知道在读哪一组 |

**为什么搜索要按 token**：直接子串匹配对多词输入是全灭的（`trellis cont` 匹配不到
`trellis-continue`、`chat composer` 匹配不到 `ChatComposer.tsx`），而用户搜索时几乎
总是打关键词而非完整标识符。命令的 `description` 与文件的目录片段也入关键词。

> 测试注意：jsdom 没有布局，`scrollIntoView` 由 `src/testing/setup.ts` 在
> `HTMLElement.prototype` 注入 `vi.fn()` 垫片；**要断言它被调用必须替换
> `HTMLElement.prototype` 上的那个**（`Element.prototype` 上赋值是静默失败的）。

### 7. 数据源复用（未变）

`paletteSources.ts` 的 `ComposerPaletteSource { kind, emptyText, getItems, onPick? }`
两件套原样保留：`/` 与 `@` 的差异只剩「数据从哪来」与「选中后做什么」。命令列表来自
`list_agent_commands`（按 agentId 缓存，会话期内不变），文件树来自 `readDirTree`
摊平（`@` 提及与附件弹窗共用一份）。

### 8. 键盘与 IME

- Enter 发送、Shift+Enter 换行；**弹层有候选时 Enter 归弹层**（AC7）。实现要点：
  PM 的 `someProp` 先跑 editorProps 再跑插件，所以发送分支必须**主动**问
  `controller.isPopupConsumingEnter()` 并让路 —— 不能假设「插件会先消费」。
- 候选为空时弹层只消费 Escape，Enter 回到发送（空态契约）。
- IME：ProseMirror 原生处理组合；`handleKeyDown` 里 `event.isComposing` 时直接放行。
  **不要**再叠一层自研 composition 拦截（与上述三层加固同族的过度补偿）。

### 9. 已退役符号（不得回潮）

`ComposerMirror` / `paletteHighlight`（`tokenizeHighlights`、`segmentHighlights`）/
`paletteTrigger` 的 `findTrigger`、`applySelection`、`triggerStartAt` / `.composer-mirror`
与 `.composer-token*` CSS / `.composer-textarea` 与组合期门控 CSS。

护栏：`composerWiring.test.ts` 的「retired textarea/mirror architecture」用例 ——
**剥注释后**扫描 `agent-chat/` 生产文件（注释里提「已删除」不算回潮，参照
quality-guidelines §18b）。

### 10. 对应测试

| 文件 | 覆盖 |
| --- | --- |
| `composer/__tests__/editorSchema.test.ts` | 序列化 golden（形状 / 空格 / CJK / 旧草稿迁移） |
| `composer/__tests__/RichComposer.test.tsx` | Enter 发送 / Shift+Enter / IME / 草稿恢复 / **回环 setContent=1** |
| `composer/__tests__/RichComposerSuggestions.test.tsx` | `/` 与 `@` 触发、↑↓、Enter 选中（AC7）、能力位门控（AC1）、Esc 恢复发送 |
| `composer/__tests__/ChipView.test.tsx` | chip 渲染 / 类型化配色 / 整块删 |
| `__tests__/ChatComposerPalette.test.tsx` | ChatComposer 接线：序列化交 onSend、按钮 disabled 派生、附件共存 |
| `__tests__/ComposerPalette.test.tsx` | 弹层骨架（纯展示 + 点击选中；键盘不在此层） |
| `__tests__/composerWiring.test.ts` | 能力位链路 / 回环结构 / 外部投递 / 退役符号 四处静态护栏 |

### 历史形态（textarea 时代，仅供其他纯文本场景参考）

旧契约是 `handleKeyDown(e) → boolean`：弹层先收、返回值即「是否已消费」，调用方据此
`preventDefault` 并短路发送；未打开或 IME 组合中恒返回 `false`。**只要输入载体仍是
textarea 且弹层是自己实现的状态机，这个契约就成立**（返回 `void` 会让调用方猜，猜错
就是 Enter 双触发）。agent chat 不再属于这个场景 —— 它由 suggestion 引擎承担。

---

## 「能不能打开这个会话」是**一个**纯函数，不是一个 `disabled` 表达式（2026-11-11）

### 背景

团队成员行的主按钮曾经只有两种状态（活 ⇒ 可点，死 ⇒ 置灰），于是「进程没了但对话还在」
被压成「不可点」，用户唯一的出路是点开一个**会静默起空白 CLI** 的路径。加上恢复能力之后，
同一个问题有四种答案，其中两种可点、两种不可点，且**它们的恢复动作相反**（接管旧进程 /
起新进程续接 / 只读历史 / 没有会话）。

### 模式

判据只有一处：`features/agent-team/utils/memberTerminal.ts::openTerminalAction`，输出
`{ enabled, label, reason, kind }`，`kind ∈ live | resume | archive`。组件**只读结果**，
不得自己写 `disabled={!member.session.live}`（那正是「按钮在、点了必失败」的成因）。

| `session.live` | `resumable` | 有原生 id | `sealed` | kind | 文案 |
| --- | --- | --- | --- | --- | --- |
| ✅ | — | — | — | `live` | 打开会话 |
| ❌ | ✅ | 有 | ❌ | `resume` | 恢复会话 |
| ❌ | — | 有 | — | `archive` | 查看记录 |
| ❌ | — | 无 | ❌ | `live`（禁用） | 暂无会话 |
| ❌ | — | 无 | ✅ | `live`（禁用） | 已关闭 |

顺序是契约：`live` 最先（封存成员在收尾窗口里仍可能是活的，那时接管它才是有用的动作）；
`resumable` 高于 `archive`（**接管新进程**与**只读历史**不是一回事）。

### 规则

- **不可点必须给可见文字理由**（`reason` 由调用方渲染在按钮旁）：`disabled` 元素不可聚焦，
  只挂 `title` 等于没有理由。
- `resumable`、`session`、`sealed` 全部来自后端快照（派生字段），前端**不缓存副本**（红线 17）；
  组件不重新合成判据，需要「这个队有没有可恢复成员」时走同一个函数的批量版
  （`hasResumableMember`）。
- 能力与意图是两个维度：`resumable`（CLI 有没有续接形态）与 `sealed`（用户关没关过）。
  合成一个布尔会让「已封存」显示成「可恢复」，而后端会拒绝 —— 判据必须与执行同源。

### 恢复会话 = 打开会话（2026-11-13，只对成员级）

`kind === 'resume'` 走完不能就停在「进程起来了」这一步：用户指的是**一个成员**，他要的是
回到那个成员的对话里，而那一瞬间行上的按钮已经变成「打开会话」—— 让用户再点一次就是把
一次意图拆成两次。

| 范围 | `team_resume` 之后 |
| --- | --- |
| 成员级（花名册行 / 抽屉头 / 待批队列）| 自动接管它**新起**的那个 PTY |
| 整队（头部「恢复团队」）| **只**起进程，一个 tab 都不开（N 个 tab 会换掉用户眼前那一屏）|

三条实现契约：

1. `team_resume` 只回成员 id（`TeamResumeReport.resumed`），新 `terminalId` 是后端在这次恢复里
   **新铸的**，只存在于重取后的快照 ⇒ `useTeamResume.onSettled` 必须可 await、且被 await，
   否则调用方拿到的是恢复前的快照（句柄 `null`，静默退化为「屏幕上什么都没变」）。
2. 「要开谁」的判据是 `utils/memberTerminal.ts::resumedTerminalTarget(members, memberId)`：
   没有句柄就返回 `null` 并**什么都不做**（`cold` / `failed` / 快照滞后）。绝不拿旧 id 去接管
   （症状：「会话 id 找不到」），也绝不降级成只读历史（症状：「点了恢复，对话没有回来」）。
3. 只有 `report.resumed` 里的成员才落点（`useTeamResumePanel` 的成员级入口）：报告是事实，
   `cold` / `failed` 的成员没有新进程可开。

### 测试

`utils/__tests__/memberTerminal.test.ts`（五态 + `resumable × sealed` 正交矩阵 +
`resumedTerminalTarget` 的三种落点）、
`RosterRow`/`MemberDetailDrawer`/`MemberApprovalQueue` 的派发用例（点击 ⇒ `team_resume(teamId, memberId)`）、
`TeamHeader` 的「恢复团队」显隐（`open` + 至少一个可恢复成员）、
`TeamPanel.roster.test.tsx`（成员级恢复 ⇒ 自动接管**新**句柄；整队恢复 ⇒ 零 tab）、
`hooks/__tests__/useTeamResume.test.ts`（报告回传 / `onSettled` 被 await）。

---

## 改名 = 改名（2026-11-14，跨域：团队行 → tab 标题）

团队名在后端只有一处（`Team.name`，判据见 `backend/team-domain.md` §3.5.3），而它在**两个域**
各有一份投影：dock 面板（读快照）与 tab 栏（`title` 是建 tab 那一刻的快照）。改名只改后端那
一行，投影不追的症状是「列表叫新名字，tab 上还写着『队长 · 旧名』」—— 而它在任何单域测试里
都是绿的。

| tab | 展示位 | 靠什么认「这是这支队」 |
| --- | --- | --- |
| 看板 / 分配图（`team-board`）| `title`（`看板 · <队名>`）+ **`data.teamName`** | `data.teamId`（tab 自己的地址）|
| 队长终端（`terminal`）| `title`（`队长 · <队名>`）| `data.ptySessionId` 等于快照里队长的句柄（后端全局铸造）|

三条实现契约（`app/dock/wrappers/teamRenameTabs.ts` + `TeamPanelWrapper.handleTeamRenamed`）：

1. **判据只读 tab 自己的地址，不读环境**。不要从「当前打开哪支队」（`teamStore.snapshot`）或
   「当前激活哪个工作区」（`activeWorkspaceSession`）推：列表态改名时前者是**上一个打开过的
   队**，切过工作树时后者**不是 tab 所在的那个**。两者都只在「环境恰好等于事实」时成立，
   症状分别是「改 A 的名，B 的队长 tab 变成了 A 的新名字」与「改名只改了一半」。投影因此
   **扫全部 tab 空间键**，空间键只用于写回（`updateTab(key, …)`），不参与判定。
2. **队长句柄必须来自「就是这一队」的快照**：`snapshot.team.id === teamId` 不成立 = 不知道该开
   谁 ⇒ `leaderTerminalId: null`（终端一个都不碰，看板 tab 不受影响）。
   **这个空值是有代价的**：在列表里改一支**未在面板打开**的队的名，它的队长终端 tab 标题
   会留在旧名字（句柄只在快照里，而 live-sessions 的读接口不带团队归属）。这个代价是故意
   付的 —— “不猜”比“改错另一支队的 tab”便宜，而且后者是不可见的错误（面板 / 单测全绿）。
   真要补上它，正确的路子是让**快照携带**它（已经带了）而不是往 `TeamSummary` 里塞一个
   活句柄：列表载荷装资源态，下次就会有人拿它当“这个成员还在跑”的判据。
3. **`data.teamName` 与 `title` 一起写**：`teamName` 不只是渲染副本 —— 重新打开 / 去重 / 宿主
   展示都读它，只改 `title` 会留下「标题新、数据旧」的两份事实。

### 测试

`app/dock/wrappers/__tests__/teamRenameTabs.test.ts`（句柄认人 / `data.teamId` 认看板 /
`teamName` 同步 / **跨工作区照样命中**）、
`TeamPanelWrapper.wiring.test.tsx`（头部改名 ⇒ 两种 tab 都跟上；**在列表里改另一支队的名 ⇒
不碰当前打开那支队的队长终端**，这条没守住就会跨队写错数据）、
`features/agent-team/components/__tests__/TeamPanel.teamList.test.tsx`（行内提交 / 取消 /
空名不请求）。

---

## 画布 pan 与列表排序的边界（2026-11-13，分配图视口）

### 为什么这里**不用** dnd-kit

上面「项目列表拖拽排序」与「❌ 自实现 Pointer Events 拖拽」两节针对的是**重排元素顺序**：
有 `SortableContext`、有落点判定（`closestCenter`）、有 `onDragEnd(active, over)` 产生的新顺序。
分配图（`features/agent-team/components/TeamFlowGraph.tsx`）的拖拽**不改变任何元素顺序**，
只改滚动容器的 `scrollLeft / scrollTop` —— 没有 droppable 可判，把 `DndContext` 拖进 SVG
反而会把「排序」和「看视口」两件事混成一个抽象。这是标准 pointer 事件 + 滚动位置，不是
被替换掉的那套自研排序拖拽。

### 约束（都踩过或能静默失效）

| 点 | 做法 | 否则 |
| --- | --- | --- |
| wheel 的 `preventDefault` | 容器上 `useEffect` 里 `addEventListener('wheel', h, { passive: false })`，卸载 `removeEventListener` | React 的 `onWheel` 是 **passive 合成事件**，`preventDefault()` 被忽略并打控制台警告，页面跟着一起滚 |
| zoom 的真相源 | `zoom` 有值 = 受控（`onZoomChange` 回写），省略 = 组件内一份 `useState`；**绝不两边各存一份再同步**（红线 17 同族） | 中央 tab 与 dock 各显示一个不同的倍率 |
| 纯逻辑 | `utils/flowViewport.ts` 的 `clampZoom` / `zoomFromWheel` / `isPanClick` 可直测，组件只做「事件 → 纯函数 → 写 state / scroll」 | 阈值 / 步长散在 JSX 里，只能手动拖鼠标验证 |
| 拖完的 click | 容器 `onClickCapture`：总位移超过 `PAN_CLICK_THRESHOLD`(4px) 时 `stopPropagation + preventDefault` | 拖完手一松误开任务详情；零位移的正常点击**必须**仍能点开 |
| 指针约束 | 主键（`button === 0`）+ `isPrimary`；`setPointerCapture` 让指针移出容器仍继续拖 | 右键 / 多指第二触点抢走 pan；指针移出后拖不动 |
| 键盘等价 | 中央 tab 保留 `+/-/重置` 按钮与百分比文字 | 无鼠标 / 读屏用户没有任何缩放路径 |

按钮步长（0.25）与 wheel 步长（0.1）**各自独立**：一个是点一下走一大格、一个是滚格微调，
手感不是同一件事，别为了「DRY」硬合成一个常量；但 `ZOOM_MIN/MAX` 与钳制只有一份实现。

判据：`utils/__tests__/flowViewport.test.ts`（三个纯函数）、
`components/__tests__/TeamFlowGraph.test.tsx`（受控 wheel 回写、非受控 SVG 宽度变化、
原生非 passive 注册与清理、pointer 拖动改 scrollLeft 且吞 click、零位移反证）、
`components/__tests__/TeamBoardCenterView.test.tsx`（中央 tab 的 `zoom` + `onZoomChange` 接线）。
---

## 拖拽投递：插入端口模型（file-drop-insert-ports，勿回退）

### 1. 触发场景与事故

从文件树拖文件/目录「到某个能输入的地方」。2026-11 实测缺陷：拖到输入位置**什么都没发生**，
Console 无错、窗口里有激活终端。根因不是「paneId 默认值写错了」，而是**投递方在猜一件只有
渲染方才知道的事**：`terminalRouting.insertToTerminalTarget` → `resolveTerminalEntry` 的
`paneId` 默认 `'p1'`，而终端缓存键是 `terminalAddress(session, tabId, paneId)` ⇒ 终端只要
不在第一个 pane（右侧 dock / 分屏）就必然 miss，且 `{ ok: false }` 静默无提示。

### 2. 契约

```
注册（渲染方，各自带身份）               仲裁（useFileDrop，唯一实现）
shared/inputs/insertPorts.ts   ←── ① 指针所在端口（dragover 记坐标 + elementFromPoint）
  port = { id, kind, sessionKey,  ② 焦点所在端口（焦点是端口的键，不是元素类型）
           el, isActive, insert } ③ 聚焦的普通文本控件（合成端口，execCommand('insertText')）
                                  ④⑤⑥ session 的激活端口（isActive）：
                                         agent-composer → code-editor → terminal
                                  ⑦ 非激活端口兜底（composer → terminal，code-editor 不参与）
                                  ⑧ onUnhandled（toast + console.debug，禁止静默）
```

1. **端口由渲染方注册**：PTY sessionId / paneId / 是否激活 / DOM 根只有它同时持有。
   投递方**不得**扫缓存、拼 key、`endsWith` 反解身份（红线 12）。
2. **每一级都真的调 `insert()`**：能不能落地由端口返回值回答；`false` 继续降级，
   最终必到 ⑦。**静默 return 是缺陷**（这次事故查了半天就因为它）。
3. **禁止复活标签名启发式**：`isTextInputElement(document.activeElement)` 当年被 xterm 的
   `<textarea class="xterm-helper-textarea">` 骗过 —— 判据恒真，文本被投给零监听者的 DOM
   事件后消失。「焦点在输入框」只能作为**③ 的合成端口**，且必须用「值/选区是否真的变了」
   判定成功（`execCommand` 失败即 false）。
4. **域边界**：`features/file` 不 import UI；可见性由调用方注入
   （`useFileDrop({ onUnhandled })`，`ProjectView` 传 `showToast`）。
5. **文本控件插入用 `execCommand('insertText')`**（保 undo、能驱动 React 受控组件）；
   不要手写 value setter + 手工 dispatch（会绕过受控状态，产生「界面有、state 没有」）。
6. **激活端口先于非激活兜底**（2026-12-24）：④⑤⑥ 只认 `isActive()`（`selectCurrentTabId`，
   与「插入当前」仲裁同源），⑦ 才轮到非激活端口。历史缺陷：④ 曾对 composer 用 `activeFirst`
   连后台 composer 也试，而 `insertIntoComposer` 只要实例挂载就返回 true ⇒ ⑤⑥ 永不执行，
   表现为「拖拽固定插进 agent chat，而不是光标激活的输入框」。激活段的种类顺序与
   「插入当前」共用 `shared/inputs/activeInput.ts::tryActivePorts`（含 `ACTIVE_INPUT_KINDS`），
   不得分叉。

### 3. 护栏

- `useFileDrop.test.ts`：`terminal_in_a_non_default_pane_receives_the_path`（非默认 pane 回归钉）、
  `inactive_composer_does_not_preempt_the_active_editor` / `_active_terminal`（激活输入优先的回归钉）、
  `inactive_composer_still_accepts_when_nothing_is_active`（兜底不回退）、
  `unhandled_drop_calls_onUnhandled`、仲裁顺序（指针优先于焦点优先于激活端口优先于兜底）。
- `shared/inputs/__tests__/insertPorts.test.ts`：pointer / focus 解析、引用计数
  （StrictMode 双挂载：先卸载不得摘掉仍存活者）。
- `textControlPort.test.ts`：input / textarea 成功；button 不算文本端口。
- `rg -n "resolveTerminalEntry\(" src/features/file` 零命中（拖拽路径不许再按 paneId 猜）。

### 4. 已知边界（Out of scope，另行立项）

**外部文件拖入**（Finder / 资源管理器 → 窗口）全仓零 `onDragDropEvent` 监听，
`dragDropEnabled` 默认 true 由 Tauri 在 WKWebView 层接管 ⇒ 静默无反应。
要支持需窗口级事件接线，并与内部 HTML5 拖拽的互斥策略一起定。

## 「插入当前」：prompt 投递按激活输入端口仲裁（2026-12-24）

状态栏 Prompts 下拉与 Insert Prompt 对话框的主路径不再写死终端 / agent，而是插入到
**当前激活的输入框**。唯一实现：`shared/inputs/activeInput.ts::insertIntoActiveInput(sessionKey, text)`。

```
① resolvePortAtFocus(sessionKey)      焦点所在已注册端口（composer / 代码编辑器 / 终端）
② focusedTextControl()                焦点普通 <input>/<textarea>（真落地才 true）
③ portsOf(sessionKey, kind) 中 isActive() 的端口
   kind 顺序: agent-composer → code-editor → terminal
全失败 → false（调用方 clipboard 兜底 / toast）
```

契约：

1. **与文件拖拽同序、不同级**：复用 `insertPorts` 注册表与 `resolvePortAtFocus` / `portsOf` /
   `focusedTextControl`，但**无指针级**，且只认 `isActive()` 为真的端口。端口的 `isActive()`
   判据是 `editorTabSelectors.selectCurrentTabId`（`lastTabActivation` 指向且存活的 tab，覆盖
   中心 / dock / pinned；无则回落 `selectActiveTabId`）—— **不能只用 `selectActiveTabId`**：
   右侧 dock 里的 agent-chat / 终端（`docksNewTabs: true`）默认停靠右栏，只看中心激活组会把它
   误判成非激活。`'current'` 失败不回落 agent（`insertToAgentInput` 会挑后台 tab，与「当前
   激活」语义冲突），直接 clipboard 兜底 + toast。端口 `isActive()` 的三处注册方（代码编辑器 /
   composer / 终端）共用 `shared/inputs/insertPortActivation.ts::createCurrentTabIsActive` ——
   判据在某个注册方里分叉，仲裁就会把后台 tab 当激活输入。
2. **能力通道**：`TerminalInsertApi.insertToCurrentInput`（`ProjectView` 注册，
   `activeWorkspaceSession(id).key` + `insertIntoActiveInput`）。`PromptInsertTarget` 增加
   `'current'`；`useInsertPromptToWorkspace` 的 `'current'` 分支只走当前输入或 clipboard。
   agent / current / terminal 三条通道共用 `ProjectView` 的 `insertWithActiveSession`
   （身份命令式现取 store；无激活项目 / 抛异常 → `false`）。
3. **选择器自己的搜索框不是目标**：选择器打开后会占住焦点（Radix 模态还把焦点锁在对话框内），
   此刻 `document.activeElement` 是搜索框。两个选择器在打开前记住 `document.activeElement`
   （状态栏 chip 在 `mousedown` 捕获 —— Chromium 的 mousedown 默认行为会把焦点移到按钮；
   Insert Prompt 在 `open` 翻转的独立 effect 里捕获，不能放进会随 `prompts.length` 重跑的
   effect），投递前 `rememberInsertFocus(el)` 登记给仲裁（单次消费）：仲裁只认这个元素（端口 /
   普通文本控件），**跳过实时焦点**，再回落激活端口。捕获与交还收敛在
   `shared/inputs/insertOpenerFocus.ts`（`useInsertOpenerFocus` + `handBackInsertFocus`）——
   选择器未投递就关闭时必须 `consumeOpener()` 丢弃登记，否则下一次键盘打开会消费到过期元素。
   两个选择器的 ↑↓ / Enter 高亮导航同样收敛在 `shared/hooks/useListHighlightNavigation.ts`。
   `PromptInsertDialog` 用 `flushSync` 同步
   关闭对话框再恢复焦点并投递（否则焦点陷阱挡住 `el.focus()`，文本控件的 `execCommand` 落空）。
4. **状态栏不再切 tab**：删除 `revealTerminalTab`；terminal 端口仅在它是当前 tab 时才会被
   ③ 命中，焦点在终端端口时本来就可见。
5. **对话框仍保留显式终端入口**：Shift+Enter / 右键 → `'terminal'`；Enter / 左键 → `'current'`。

护栏：`shared/inputs/__tests__/activeInput.test.ts`（仲裁顺序 / 失败降级 / 非激活与跨 session 不接）、
`shared/inputs/__tests__/insertOpenerFocus.test.ts`、`shared/hooks/__tests__/useListHighlightNavigation.test.ts`、
`useInsertPromptToWorkspace.test.ts`（`'current'` 成功与兜底）、`PromptsStatusSection.test.tsx`、
`PromptInsertDialog.test.tsx` / `PromptDialogHost.test.tsx`（目标与投递前失焦）。

## 编辑器选中 AI：胶囊 ⇄ 面板（两级 Esc，2026-12-07）

选中代码后的 AI 入口是**两态单事实源**：`useSelectionAiController` 的 `aiPanelOpen`（经
`useFileEditorState.selectionAi.panelOpen` 暴露）同时由点击胶囊与 `⌘K` / `Ctrl+K` 写入，
容器 `SelectionToolbar` 只按它切换「胶囊 / 面板」。

- **`⌘K` 只在选区非空时拦截**：keymap 处理器经稳定 ref（`askSelectionRef`）注入
  `useEditorExtensions`，空选区返回 `false` —— 处理器若直接进 memo 依赖，会按选区变化反复
  `reconfigure` 整个扩展世界。
- **Esc 两级**：面板开 → 收起回胶囊（选区保留）；胶囊态 → 关闭（清选区）。面板内 Esc 自己
  `preventDefault()`，容器挂在 `document` 的监听据 `defaultPrevented` 让路，避免一次按键降两级。
  收起后焦点回到编辑器，第二级 Esc 不经过面板 DOM，所以必须有文档级监听。
  反过来，**所有 document 级 Esc 消费者都有让路义务**：监听首行 `if (e.defaultPrevented) return;`
  （先例 `ProjectSwitcherItem`）。否则一次 Esc 会同时关掉弹出层与其下的面板。
- **Esc 的归属按焦点上下文判定，不按「工具条是否可见」**：焦点在工具条内或代码编辑器里
  （`.cm-editor`）才由选区工具条处理；焦点在其它文本控件（Chat composer、搜索框、终端）必须
  让路。判据复用 `isEditableKeyboardTarget`（它已把 CodeMirror 排除在「可编辑控件」之外），
  不另写第三份。否则用户在 Chat 输入框按 Esc 会顺带关掉选区工具条并抢走焦点。
- **面板内失败不静默**：派发返回 `{ ok: false, error }` 时面板保留并内联展示；成功由宿主
  写回偏好、关闭面板并清选区。
