# 不变量强制层级（Invariant Enforcement）

> **目的**：让「不变量必须有机」这条规则本身成为机制。凡是被称为「硬指标 / 红线 / 不变量」
> 的东西，都不允许停留在文档或 AI 复审层而无人知晓——要么有可解析的强制落点，要么显式登记
> 为可见债务。

---

## 第一性原理

约束的价值 = 违反成本 × 违反概率。约束的**存储位置**必须与它的**强制层级**一致；存错层 = 约束失效。

一条约束可能待在这些层（从强到弱）：

| 层 | 含义 | 例子 |
| --- | --- | --- |
| `type` | 编译期：非法状态**写不出来** | `WorkspaceRef` 的 `Eq/Hash` 由 `key()` 定义 |
| `structure` | 模块 / 所有权：装配点唯一，**绕不过** | `WatcherEventSink` 端口 + 组合根装配 |
| `guard` | 确定性静态判据（CI 可复现） | `tools/guards/checks/*` |
| `lint` | 既有 lint 规则 | `.eslintrc.cjs` 的某条规则 |
| `test` | 行为测试（含护栏自测、golden） | `cargo test` / `vitest` |
| `prose` | 无法机械化：文档 + AI 复审 | 必须写明理由，且**每次运行可见** |

**规则**：被称作「硬指标」的东西不得停在 `test` / `prose` 之下；确实无法机械化的，必须登记为
`prose` 并写明理由与兜底——**可见债务**，而非**沉默债务**。

> 三条历史延期项（服务层依赖 `AppHandle`、`statuses` 绕过 selector、组件越 300 行）正是
> 「约束存错层」的实例：分别该在 `structure` / `structure` / `guard`，却落在了 `prose`。

---

## 机读台账

唯一事实源：`tools/guards/ledger/invariants.json`。

```jsonc
{
  "tiers": { "type": "…", "structure": "…", "guard": "…", "lint": "…", "test": "…", "prose": "…" },
  "invariants": [
    {
      "id": "repo-unit-key-single-source",
      "title": "Workspace身份只能由 WorkspaceRef / WorkspaceSession#key 产出",
      "tier": "guard",
      "enforcement": [
        { "kind": "guard", "ref": "check_workspace_identity" },
        { "kind": "test", "ref": "tools/guards/tests/test_check_workspace_identity.py" }
      ],
      "red_line": 12
    }
  ]
}
```

字段：

- `id` / `title`：非空，`id` 全局唯一。
- `tier`：六档之一。
- `enforcement`：非空数组，落点是**指针**（不复制规则正文 —— 正文仍单一事实源在各自 spec）：
  - `guard` → `tools/guards/checks/{ref}.py` 必须存在；
  - `test` → `ref` 路径必须存在；
  - `lint` → `ref` 必须出现在 `.eslintrc.cjs`；
  - `type` / `structure` → `ref` 路径必须存在且该条必须带 `note`（说明机制）；
  - `prose` → 必须带 `reason`（并会被打印）。
- `red_line`：可空；可为单个编号或编号数组；非空时每个编号都必须存在于 `agents_md_routing.json` 的 `signatures`。

门禁：`check_invariant_enforcement`（`pnpm guards run` / `pnpm lint` 已含）。

---

## 新增一条不变量

1. 判定它的**强制层级**（上表从强到弱）：能落 `type` / `structure` 就不要落 `guard`，能落
   `guard` 就不要落 `prose`。
2. 实现该层的机制（类型 / 端口 / guard / lint / test）。
3. 在 `ledger/invariants.json` 追加一条记录，填 `id` / `title` / `tier` / `enforcement` / `red_line`。
4. 跑 `python3 tools/guards/run.py run`：落点解析失败、缺 `note`/`reason`、重复 `id`、红线引用
   不存在，都会直接变红。

---

## 与 `check_agents_md_size` 的分工

| 护栏 | 保证 |
| --- | --- |
| `check_agents_md_size` | 红线**正文**在恰好一处、索引表落点声明与正文一致、体积预算 |
| `check_invariant_enforcement` | 每条不变量**有可解析的强制落点**；`prose` 债务可见；guard → 红线引用完整 |

前者管「规则写在哪」，后者管「规则靠什么强制」。两者都以机读台账为单一事实源。

---

## 编排单源：门禁声明与接线（gate orchestration）

**什么被收敛**：门禁的「命令 / 归属套件 / 生效上下文 / 平台 / 目标 CI job / 预算 / scope」
声明在唯一数据文件 `tools/guards/ledger/gates.json`；三个消费端（`package.json`、
`lefthook.yml`、`.github/workflows/ci.yml`）只**读**它，不再各自手抄门禁清单。
不变量 `gate-topology-single-source` 由 `check_gate_topology` 强制：
**A1** 声明了 `ci` 的 gate 必须出现在它声明的 `ci_job` 里（支持 `pnpm <script>` 与裸命令）；
**A3** `lefthook.yml` 的 hook 只允许对框架的单次调用，不得再手写门禁命令或出现 `&&`；
**A5** 并发度派生策略只有一处（`core/platform.py::default_jobs`），三个调用点
（`package.json` / `lefthook.yml` / `ci.yml`）只写 `--jobs auto` 表达意图，不得把
`JOBS_CAP` 抄成字面量 —— 否则调上限只改到框架侧，本地档与 push 档会真的跑出不同并发度。
不变量 `gate-jobs-derivation-single-source` 由同一条护栏的 A5 判据强制。

**可见债务（批次 2，尚未落地）**：`BRANCH_PROTECTION.md` 的 required check 集 ==
`ci.yml` 的 job 集（A2）、`AGENTS.md` 的 `packages/` 豁免 == registry excludes（A4）、
缺工具链即 ERROR 的 `require_tools`。在这三条落地前，它们仍是 `prose` 级约束 —— 已知
且可见，不是沉默债务。

**新增一条门禁**：改 `gates.json` 加一条对象即可，消费端零改动（字段与校验规则见
`CONTRIBUTING.md` → "Adding a gate"）。

### 陷阱：verdict 由 findings 推导 ⇒「空 findings」是假绿

判据结论 `GuardResult.verdict` 的优先级是 `error > findings > skip > pass`。因此**任何
新的执行路径**只要能在「非零退出 / 判为违规」时产生**空 findings**，就会被判成 PASS。
2026-10-08 实测（gate orchestration 任务）：命令门禁退出码非 0 且零输出时
`verdict == PASS, exit == 0` —— 由独立探针发现，**单元测试当时全绿**。

两条防线（缺一不可）：

- `core/runner.py::_run_gate`：非零退出且无输出时，**合成一条**携带退出码的 `Finding`；
- `core/contract.py::GuardResult.violated()`：空 findings **直接 `raise`** —— 让这个非法
  状态在构造期就写不出来。

**判据**：给框架新增第三种判据形态时，先回答「违规时它给出哪一条 Finding」；答不上来
就说明它会静默通过。回归测试：
`tools/guards/tests/test_runner.py::GateExecutionTest::test_nonzero_exit_without_output_is_still_a_violation`、
`tools/guards/tests/test_contract.py::VerdictTest::test_violated_requires_at_least_one_finding`。

---

## 判例：可判定的那一半与不可判定的那一半（2026-11-25）

> 规则：「全仓搜索必须排除构建产物与依赖目录」（`docs/best-practices/general.md` §6）。

这条规则同时存在两半，分档**不同**，值得作为「不要把整条规则判给同一档」的样本：

| 那一半 | 能否静态判定 | 落点 |
| --- | --- | --- |
| **文档把错误写法当范本教出去**（`grep -r "<x>" .`） | ✅ 可判 | `guard`：`check_search_scope_excludes_build_outputs`（扫 `*.md` 围栏代码块） |
| **执行者当次搜索是否给了限界** | ❌ 命令行不进仓库 | `prose`（写明理由 + neeko-check 维度 B 复审兜底） |

**为什么不能因为「执行面不可判」就把整条规则降为 prose**：不可判的那一半只是规则的一半。
另一半（范本）不但可判，而且**危害更大** —— 文档示例会被逐个会话照抄，一个错误范本的
影响面是「此后每一次会话」，而一次错误的即席搜索只影响那一次。实测本仓三处「修改前先搜索」
的范本原本全是 `grep -r "<x>" .`，规则与示例自相矛盾。

**设计细节（可迁移）**：

1. **只判围栏代码块**。散文里必须能写「不要用 `grep -rn <pat> .`」—— 把反例文本也判违规，
   等于逼作者删掉「这是错的」这句话，规则会因此失去可读性。
2. **反例标记只免除紧邻上一行**，不免除整个代码块。否则一句注释就能绕过判据
   （用例 `test_exemption_does_not_leak_to_the_whole_block` 钉住这条）。
3. **`src/` 单独列出为合法**：它不含构建产物。判据的语义是「作用域是否包含构建产物」，
   不是「是否用了递归」—— 把 `src/` 也判违规会让规则退化成形式主义。
4. **扫描集为空必须 `ERROR` 而非 `PASS`**：`SCAN_PATTERNS` 失效时护栏什么都没查，
   「全绿」是最危险的假象（与 `check_script_references` 同一处理）。
