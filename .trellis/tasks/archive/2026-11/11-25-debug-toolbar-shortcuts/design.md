# Debug 工具栏快捷键 · 技术设计

## 1. 边界与职责

```
shortcutRegistry.ts          ← 绑定事实源（新增 debug category + formatBindingForDisplay）
        │
        ├─ useResolvedBinding(id)     ← 读用户覆盖（已有）
        │
        ├─ useDebugShortcuts()        ← 新增：面板级监听 + 动作分派
        │        └─ 门控：面板可见 / 有 session / 非输入框 / 无 modal
        │
        └─ DebugToolbar               ← 纯展示：title 由 props 注入
```

**为什么新建 `useDebugShortcuts` 而不是扩 `useKeyboardShortcuts`**：

- `useKeyboardShortcuts` 是**全局**监听（`window` + capture），其 `GLOBAL_ACTION_IDS`
  白名单里每个 id 都要求「面板不可见时也成立」（切 tab、开面板、导航）。
  Debug 动作的前提恰好相反：**面板不可见就没有目标 session**，全局注册只会造出
  「按 F9 触发了一个看不见的面板里的动作」这类不可解释行为。
- F7/F8/F9 在部分浏览器有默认行为（F7 插入符浏览、F8/F9 无标准但仍会被某些宿主拦截）。
  只在面板可见时 `preventDefault` 是可控的；全局注册则会在用户浏览文件时也吃掉它们。
- 与 `useGitLogKeyboardNav` 同形（`enabled` 门控 + 输入控件跳过），有既有先例。

## 2. 签名

```ts
// shortcutRegistry.ts —— 新增
export type ShortcutCategory = 'tabs' | 'editor' | 'workspace' | 'terminal' | 'dock' | 'debug';

/**
 * 平台化显示形态（与 formatBinding 并存，职责不同）。
 * - formatBinding：内部 chord 语言，供设置面板录制器回写；
 * - formatBindingForDisplay：给人看，macOS 用 ⌘⌥⇧⌃ 且无分隔符。
 */
export function formatBindingForDisplay(binding: string): string;

// hooks/useDebugShortcuts.ts —— 新增
export interface DebugShortcutHandlers {
  continue: () => void;
  pause: () => void;
  stop: () => void;
  next: () => void;
  stepIn: () => void;
  stepOut: () => void;
  rerun: () => void;
}

export interface UseDebugShortcutsParams {
  /** 面板可见 + 当前项目有选中 session + 该动作当前可用（disabled 的不响应）。 */
  enabled: boolean;
  /** 动作 → 是否可执行；不可执行时按键不 preventDefault（交还默认行为）。 */
  canRun: (action: DebugToolbarAction) => boolean;
  handlers: DebugShortcutHandlers;
}
export function useDebugShortcuts(params: UseDebugShortcutsParams): void;

// hooks/useDebugShortcutHints.ts —— 新增（或并入 useDebugShortcuts 的返回值）
/** 动作 → 平台化快捷键文本（无绑定返回 null）。 */
export function useDebugShortcutHints(): Record<DebugToolbarAction, string | null>;
```

## 3. 契约

1. **动作 id 命名**：`debugContinue` / `debugPause` / `debugStop` / `debugStepOver` /
   `debugStepInto` / `debugStepOut` / `debugRerun`。加 `debug` 前缀避免与未来通用动作撞名，
   也让 `GLOBAL_ACTION_IDS` 的排除规则可以写成前缀判断（见第 5 条）。
2. **`SHORTCUT_ACTIONS` 是唯一绑定源**：`useDebugShortcuts` 与 `useDebugShortcutHints`
   都经 `resolveBindings(config.shortcuts)` 读，禁止在组件里写 key 字符串判断。
3. **`enabled` 是硬门控**：为 `false` 时不注册监听（不是注册了再 return）—— 避免
   面板关闭后残留 `keydown` 处理器。
4. **`canRun` 决定是否 `preventDefault`**：动作不可执行（如未停住时按 F8）时不吞键，
   让默认行为继续（可预期的「无反应」优于「按键被吃掉但什么都没发生」）。
5. **不进 `GLOBAL_ACTION_IDS`**，并在 `useKeyboardShortcuts` 里加一条断言式注释 +
   测试：debug id 出现在该集合中即失败（防止后人顺手加进去造成双触发）。
6. **`formatBinding` 冻结**：其输出被 `ShortcutPanel` 录制器消费，改它会静默破坏改绑流程。
   新增显示函数而非改造旧函数。
7. **修饰键映射复用既有语义**：chord 里的 `Ctrl` 在 macOS 既匹配 `⌘` 也匹配物理 Control
   （`modifiersMatch`）。因此显示层在 macOS 把 `Ctrl` 显示为 `⌘` —— 与「默认按 ⌘」的
   用户预期一致；物理 Control 是兼容路径，不进提示。

## 4. 平台格式化矩阵

| chord | macOS | Windows/Linux |
| --- | --- | --- |
| `F5` | `F5` | `F5` |
| `Shift+F8` | `⇧F8` | `Shift+F8` |
| `Ctrl+F5` | `⌘F5` | `Ctrl+F5` |
| `Alt+Left` | `⌥←` | `Alt+Left` |
| `Ctrl+Alt+Left` | `⌥⌘←` | `Ctrl+Alt+Left` |
| `Ctrl+[1-9]` | `⌘[1-9]` | `Ctrl+[1-9]` |
| `Meta+F9`（显式次修饰） | `⌃F9` | `Meta+F9` |
| `''` / `Unbound` | `''` | `''` |

修饰键顺序固定 `⌃⌥⇧⌘`（Apple HIG 的推荐顺序是 ⌃⌥⇧⌘，从小到大），
Windows 侧固定 `Ctrl → Alt → Shift`（与 `formatBinding` 一致）。

## 5. 验证与错误矩阵

| 条件 | 行为 |
| --- | --- |
| 面板不可见 | 不注册监听；按 F9 无任何 Debug 动作 |
| 无选中 session | `enabled=false`，同上 |
| 焦点在 input/textarea/select/contentEditable | 跳过，不 `preventDefault` |
| 有 `[data-modal]` / `[data-settings-view]` / `[data-quick-open]` | 跳过 |
| 动作不可执行（`canRun` false） | 不 `preventDefault`，不调 handler |
| 用户把动作改成 `Unbound` | `resolveBindings` 返回空串 ⇒ 不匹配 ⇒ 无提示、不触发 |
| 用户改绑为冲突键 | `findConflicts` 在设置面板报冲突（既有能力） |

## 6. 测试要求

| 断言点 | 位置 |
| --- | --- |
| `formatBindingForDisplay` 8 行矩阵（macOS / 非 macOS 各一遍） | `shared/utils/__tests__/shortcutRegistry.display.test.ts` |
| `formatBinding` 输出不变（冻结契约） | 同上 |
| 注册表含 7 条 debug 动作 + category | `shared/utils/__tests__/shortcutRegistry.test.ts`（扩） |
| debug id 不在 `GLOBAL_ACTION_IDS` | `shared/hooks/__tests__/useKeyboardShortcuts.test.ts`（扩）或新断言 |
| `useDebugShortcuts`：enabled 门控 / 输入框跳过 / canRun 不 preventDefault | `runner/hooks/__tests__/useDebugShortcuts.test.ts` |
| 用户改绑后触发新绑定 | 同上 |
| `DebugToolbar` 每个按钮 title 含平台化提示、Mute 不含 | `runner/components/__tests__/DebugToolbar.test.tsx`（扩） |

**变异验证**：`enabled` 门控与 `canRun` 的 `preventDefault` 分支必须各有一条
「撤销即红」的断言（禁用门控 ⇒ 面板关闭时动作仍触发）。

## 7. 回滚点

- 只回滚 `useDebugShortcuts` 的挂载点即可停用全部快捷键，注册表条目与提示可保留
  （提示与触发解耦，不会出现「有提示但不响应」之外的不一致）。
- 不得为了让快捷键生效而把它们加进 `GLOBAL_ACTION_IDS` —— 那会引入 webview 默认行为冲突。

## 8. 键位来源（易错点）

**IDEA 与 VS Code 的调试键位完全不同，不可混称「业界惯例」**：

| 动作 | IDEA | VS Code |
| --- | --- | --- |
| Resume | `F9` | `F5` |
| Step Over | `F8` | `F10` |
| Step Into | `F7` | `F11` |
| Step Out | `Shift+F8` | `Shift+F11` |
| Stop | `Ctrl+F2` | `Shift+F5` |
| Rerun | `Ctrl+F5` | `Ctrl+Shift+F5` |

默认取 IDEA：仓库其它默认值（`F12` 跳定义、`Alt+Left` 切 tab、`Ctrl+Alt+Left` 后退）
全部是 IDEA 风格，且已有 `IDEA_SHORTCUT_PRESET`。**初版 PRD 误把 VS Code 的键位标注为
「VS Code / IDEA 惯例」** —— 写设计文档时凡出现「某 IDE 的惯例」，必须写出该 IDE 的
具体键位并核对，不要用一个笼统短语代替查证。
