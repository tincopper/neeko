# 类型安全

> 本项目中的类型安全模式。

---

## 概述

项目使用 **TypeScript 5.3+**，启用**严格模式**。类型集中在 `src/shared/types/`（按域分文件，`index.ts` 聚合导出）。类型与 Rust 后端结构体保持镜像——手动同步（没有自动生成）。

---

## 类型组织

### `src/shared/types/` 中的按域共享类型

| 文件 | 类型 |
|------|------|
| `settings.ts` | `AppConfig`、`DiffMode` |
| `project.ts` | `Project`、`TerminalEntry` |
| `agent.ts` | `AgentConfig` |
| `git.ts` | `FileChange`、`GitBranchRef`、`GitInfo`、`Worktree`、`GitStatusSnapshot` |
| `connection.ts` | `WSLProject` / `RemoteProject`、`WSLEntrySession` / `RemoteEntrySession`、`AuthMethod` |
| `file.ts` | 文件树与文件变更事件 |
| `session.ts` | `SessionStore` 等持久化模型 |

### 组件本地类型

Props 接口定义在**组件同一文件中**，不放 `shared/types/`：

```tsx
// 在 MyComponent.tsx 中
interface MyComponentProps {
  project: Project;     // 领域类型——从 @/shared/types 导入
  isActive: boolean;    // 组件特有的 prop
  onSelect: () => void; // 回调 prop
}
```

### Hook 本地类型

仅在 Hook 内部使用的类型定义在 Hook 文件中：

```tsx
// 在 useWorkspaceState.ts 中
export interface CheckoutEntry {
  path: string;
  branch: string;
}

interface WorktreeState {
  activePath: string | null;
  activeBranch: string;
  opened: CheckoutEntry[];
}
```

仅在外部消费者需要时导出类型（如 `CheckoutEntry` 被导出，`WorktreeState` 不导出）。

---

## 校验

### 没有运行时校验库

不使用 Zod、Yup 等。从后端加载持久化数据时进行手动运行时校验：

```tsx
// src/features/settings/hooks/useAppConfig.ts —— 逐字段手动校验
const saved = await invoke<Record<string, any>>("load_config");
if (saved && typeof saved === "object") {
  setConfig({
    fontSize: typeof saved.fontSize === "number" ? saved.fontSize : DEFAULT_CONFIG.fontSize,
    diffMode: saved.diffMode === "split" ? "split" : "unified",
    shell: typeof saved.shell === "string" ? saved.shell : DEFAULT_CONFIG.shell,
    // ... 每个字段与默认值对比校验
  });
}
```

这种模式确保在添加新配置字段时的向后兼容性。

---

## 常见模式

### 可辨识联合

用于行为取决于类型标签的多态类型：

```tsx
// src/types.ts
export type TerminalEntry =
  | { type: 'local'; project: Project }
  | { type: 'wsl'; distro: string; project: WSLProject }
  | { type: 'remote'; host: string; project: RemoteProject };

// 使用 —— 穷举 switch
function getProjectName(entry: TerminalEntry): string {
  switch (entry.type) {
    case 'local': return entry.project.name;
    case 'wsl': return entry.project.name;
    case 'remote': return entry.project.name;
  }
}
```

### 标签枚举类型（字符串字面量）

```tsx
export type DiffMode = "unified" | "split";

// 在接口中
status: "Idle" | "Running" | "Failed";
status: "Modified" | "Added" | "Deleted" | "Renamed" | "Untracked";
```

### 带类型的 API wrapper 调用

所有 IPC 调用通过 `features/<domain>/api/<domain>Api.ts` 封装，每个 API 函数提供明确的返回类型：

```tsx
// src/features/git/api/gitApi.ts
export function getGitInfo(transport: GitTransportKind): Promise<GitInfo> {
  return invoke<GitInfo>('get_git_info', { transport });
}

// 消费方
import { getGitInfo } from "../api/gitApi";
const gitInfo = await getGitInfo(transport);  // 类型自动推导为 GitInfo
```

API wrapper 内部始终为 `invoke` 提供泛型类型参数：

```typescript
// 正确 —— 明确返回类型
export function listProjects(): Promise<Project[]> {
  return invoke<Project[]>("list_projects");
}

// 错误 —— 返回 any
export function listProjects() {
  return invoke("list_projects");
}
```

### Record 类型用于映射型数据

```tsx
// 在 AppConfig 中
ideCommandOverrides: Record<string, string>;
agentCommandOverrides: Record<string, string>;

// 在 Hooks 中
type WorktreeStateMap = Record<string, WorktreeState>;
```

---

## Tauri 前后端类型同步

`src/shared/types/` 中的类型必须手动匹配 `src-tauri/` 中的 Rust `serde` 结构体。没有自动类型生成工具。

**修改 Tauri 命令返回类型时：**
1. 更新 `src-tauri/` 中的 Rust 结构体
2. 更新 `src/shared/types/<domain>.ts` 中对应的接口
3. 收尾跑一次 `pnpm check:quick` 验证（已含 `tsc`）；Rust 侧编译错误可先 `cargo check` 定点确认

### 层间命名约定

| Rust（snake_case） | TypeScript（snake_case） | 说明 |
|-------------------|------------------------|------|
| `current_branch: String` | `current_branch: string` | TS 通过 serde 镜像 Rust 命名 |
| `branches: Vec<GitBranchRef>` | `branches: GitBranchRef[]` | 分支 ref 来源必须保留；`/` 只是 name 数据，不能作为 local/remote 判据 |
| `worktrees: Vec<Worktree>` | `worktrees: Worktree[]` | |
| `truncated: bool` | `truncated: boolean` | |

注意：TypeScript 接口使用 **snake_case** 字段名（匹配 Rust serde 输出），而非 camelCase。

`GitBranchRef` 是与 Rust tagged union 对齐的 discriminated union：local 与 remote 分支从 IPC 到选择器、收藏、React key 和 checkout target 都使用同一个结构化值。`remote/name` 只用于显示或构造 Git start point，禁止把显示字符串传回 checkout API。

---

## 禁止模式

### 1. 无理由使用 `any`

```tsx
// 错误
const data: any = await invoke("load_session");

// 正确 —— 使用 API wrapper（内部提供类型参数）
const data = await loadSession();

// 可接受（仅当后端数据结构确实是动态的）
const saved = await loadConfig();
// 后接手动字段校验
```

### 2. 本地重复声明共享类型

```tsx
// 错误 —— TitleBar.tsx 重新声明了自己的 Project 接口
interface Project {
  id: string;
  name: string;
  path: string;
  // ... 不完整的拷贝
}

// 正确 —— 从 types.ts 导入
import { Project } from "../../types";
```

### 3. 用类型断言（`as`）绕过类型错误

```tsx
// 错误
const project = data as Project;

// 正确 —— 使用类型守卫或正确的类型标注
if (isProject(data)) {
  const project = data;
}
```

### 4. 无明确理由使用非空断言（`!`）

```tsx
// 错误
const name = project!.name;

// 正确 —— 处理 null 情况
const name = project?.name ?? "Unknown";
```

### 5. 把有序序列投影成「分隔符拼接的一行文本」

```tsx
// 错误 —— argv ↔ 一行文本 的投影不幂等
const text = args.join(' ');              // ['--sys','hello world'] → "--sys hello world"
const args = text.trim().split(/\s+/);    // → ['--sys','hello','world']
```

**判据是「投影是否单射」**：只要两个不同的源值会映射到同一个文本，反向解析就必然有损，
而表单的「读初始值 → 写回」会把这个损失**静默**落到用户配置上（打开设置页再保存一次就变了）。

实测过的错误修法：

| 做法 | 为什么不行 |
| --- | --- |
| 换更聪明的分词器（引号感知） | 只是把损失减小；`['a"b', "c'd"]` 这类值仍无法用单一引号语法表达 |
| `shell-quote` | 会做 shell 展开（`$HOME/x` → `/x`、`&amp;&amp;` → 运算符节点）。argv 是直传进程的，语义不对 |
| `string-argv` | 语义正确但无 formatter；引号内不反转义，同时含两种引号的值无法表达 |

**正解是换载体**：表单态直接持有 `string[]`，参数边界由**控件结构**表达
（`ArgListEditor`：一行一个输入框），不需要解析、引号规则或转义，往返天然无损。

**不适用的情况**：投影本来幂等时不必上数组。例：`Record<string,string>` ↔ 多行
`KEY=value`（`formatEnvText` / `parseEnvText`）是幂等的 —— 它承载「多行」这个天然布局，
不是一个会丢边界的有序序列，保持文本态更省认知。

**反回潮护栏**：`features/agent/components/__tests__/chatLaunch.test.ts` 的
「argv is never projected back to a single line」读源码断言不存在
`split(/\s+/)` / `.join(' ')` 式的 argv 处理。
