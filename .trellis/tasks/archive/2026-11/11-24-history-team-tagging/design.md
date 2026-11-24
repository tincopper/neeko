# Design · Histor 团队成员打标与红线 4 取证

## 1. 归属在哪一层求交

| 事实 | 在哪 | 谁能读到 |
| --- | --- | --- |
| 这条会话属于哪个团队成员 | `TeamMember.agent_session_id`（hook 上报，团队域唯一副本） | 团队域（`TeamManager`） |
| 这条会话是历史上哪一条 | `ConversationMeta.native_session_id` + `agent_id`（磁盘扫描） | 会话域 |

两个事实在两个域里，**都不在对方手上**。可行落点只有三个：

1. 会话扫描时读团队库 —— 会话域依赖团队域（跨域私有依赖，红线 17 的镜像禁令）；
2. 团队域镜像一份会话清单 —— 又一份会陈旧的副本（红线 17）；
3. **命令层求交**（组合根）：`list_conversations` 先拿会话页，再向团队域要
   `(agentId, nativeSessionId)` 集合，把标记填进同一份页。

选 3。与会话域的 `WorkspaceSession` 之于团队域同一条纪律：两个域各拿一半，拼装属于组合根。

**为什么不用前端 join**：`SessionView` 刻意不暴露原生会话 id（它只回答“这条 live 会话是谁的”），
而 History 里的会话大多数**没有** live 条目（进程早退了）。前端 join 只能标出“正在跑的”，
历史里最需要区分的那部分恰好标不到。

## 2. 打标是纯函数

`mark_team_member_sessions(items, member_sessions)`：

- 判据 = `(agent_id, native_session_id)` **精确成对相等**。只比原生 id 会把另一个 CLI 下
  同名 id 误标（不同 CLI 的会话命名空间互不相干）；
- 空集合 ⇒ 一条都不改（没有团队的机器上零行为变化）。

`ConversationMeta.team_member` 是 `#[serde(default)]`：旧磁盘索引（已存在 `disk_index` 文件）
没有这个字段时按“普通会话”读，而不是让整份索引解析失败。

**关闭的团队也标**：`team_close` 归档成员行但行仍在（`agent_session_id` 也还在），
所以“用户重开之前想回头读的那些历史”仍然可辨 —— 这正是不前端的那个洞。

## 3. 前端：拆组而不是过滤

`partitionTeamMembers()` 把清单拆成 `mine` / `team`，`ConversationList` 对 `mine` 照旧按日期分组，
再在**末尾**追加一个 `Team members` 分组：

- **可见性不变**：它们仍在同一份列表里、仍可点开 / 恢复 / 删除；
- **语义分开**：用户在 History 里数“我自己昨天做了什么”时不会数到 agent 替团队做的事；
- **空集合 ⇒ 分组与今天逐字一致**（回归锚点，用例钉住）。

放末尾而不是开头：History 的默认读法是“最近的我自己”；把团队那组插到最上面等于每天多一次滚动。

行内标记是**可见文字** `Team`（`aria-label="Team member session"`），不靠颜色或 hover ——
红线 14 同族：归属是可见面上的一句话。

## 4. 红线 4 的取证

`a_member_detail_never_carries_a_transcript`：把任务行与事件流填到上界，然后

1. 序列化 `< 2MB`；
2. **线上键集恰好是那六个**（`member` / `tasks` / `tasksTruncated` / `awaitingApproval` /
   `events` / `eventsTruncated`）。

第 2 条才是守卫：将来有人往 `MemberDetail` 上挂 transcript 字段时，第 1 条可能仍然通过
（一条会话可以很小）。红线 4 要的是「正文**永不**过 IPC」，不是「正文通常不大」。