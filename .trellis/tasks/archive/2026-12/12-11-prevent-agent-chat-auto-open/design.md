# Design — Prevent Agent Chat from opening on project selection

## 1. Root cause

`useDockTabHostContent()` derives docked tab counts for the currently active workspace. When the active project changes, the count changes from the previous project's count to the target project's count. `useDockTabHostReveal()` currently treats every increase as “new content arrived” and calls `activateView(tabHostView(slot))`.

That rule is correct for a new tab created in the current workspace, but wrong for a project switch: a target project may already contain a docked Agent Chat tab that the user has not chosen to reveal in this navigation. The count increase is a projection change, not a user action.

The bug is in the app-level reveal coordinator, not in Agent Chat and not in `openAgentChatTab()`.

## 2. Scope and contracts

### In scope

- `src/app/hooks/useDockTabHostContent.ts`
- `src/app/hooks/useDockTabHostReveal.ts`
- `src/app/shell/AppShell.tsx` only if the coordinator interface needs an explicit workspace identity
- app-level tests for dock host reveal and project/workspace changes

### Out of scope

- Agent Chat tab creation, restore, resume, or conversation history loading
- `editorStore` tab storage or layout semantics
- Terminal / Files / Git panel behavior beyond preserving the shared reveal invariant
- A new global “last user intent” mirror in a feature store

### Required behavior

- Same workspace, count increases: reveal the corresponding dock host. This preserves active creation/opening paths.
- Workspace key changes: adopt the new counts as the baseline without revealing any host. Existing target tabs are projection state, not newly arrived content.
- Explicitly activating a session row must reveal the selected tab's existing dock host immediately, even when its count did not increase; this is a user intent path, not the automatic reveal effect.
- Same workspace, count decreases or stays equal: do not reveal.
- No tab data or layout mutation occurs during project selection.

## 3. Proposed implementation

Pass the active workspace key together with the docked counts into the reveal hook, or expose a stable workspace identity from the content hook. Keep the previous snapshot as:

```ts
interface DockTabHostSnapshot {
  workspaceKey: string | null;
  counts: DockTabHostContent;
}
```

On each effect:

1. Read the previous snapshot.
2. If `workspaceKey !== previous.workspaceKey`, replace the snapshot with the current one and return. No `activateView` call.
3. Otherwise compare each slot. If `counts[slot] > previous.counts[slot]`, call `activateView(tabHostView(slot))`.
4. Store the current snapshot for the next render.

The workspace key must come from the same `useActiveWorkspaceKey` identity source already used by `useDockTabHostContent` and `DockTabHostWrapper`. Do not derive it from a tab key string or project path in the reveal hook.

This keeps the coordinator stateless with respect to user intent: it only distinguishes a workspace projection boundary from a same-workspace count delta. The existing `editorStore.addTab` / explicit `moveTabToSlot` / `useDockBarOpenTab` behavior remains unchanged. The live-session activation path uses the shared `selectDockSlotOfTab` selector and `dockStore.activateView` after `activateTab`, so left-side session clicks can reopen an already docked Chat tab without relying on a count transition.

## 4. Why this is the smallest correct fix

- It changes one shared app-level comparison instead of adding Agent Chat-specific exceptions.
- It preserves automatic reveal for newly added tabs in the current workspace.
- It does not need to know whether the tab is Agent Chat, Terminal, or another dockable kind.
- It does not maintain a shadow copy of which tab the user “intended” to open.
- It handles switching between any two projects/workspaces consistently.

## 5. Test design

Add or extend `src/app/hooks/__tests__/useDockTabHostReveal.test.ts`:

1. Initial mount establishes the baseline and does not reveal.
2. Same workspace count `0 → 1` reveals the matching host.
3. Same workspace count `1 → 2` reveals again, including a previously non-empty collapsed host.
4. Workspace `A → B` with B already containing a docked Agent Chat count does not reveal.
5. After switching to B, a later B-local count increase does reveal.
6. Switching workspace while the host is already visible does not hide or toggle it; the hook simply avoids issuing a new activation.
7. Clicking a live-session row whose tab is already docked activates that tab and reveals its host.

Use a mocked `useDockStore.getState().activateView` and assert calls by slot. The test should exercise the actual hook inputs, including workspace identity, rather than asserting only on a pure helper disconnected from the effect.

## 6. Prompt insertion focus

External prompt delivery already converges on `agent-chat/components/composer/editorRegistry.ts` through
`insertToSessionAgent()` and `insertAgentInput()`. After the editor registry inserts the prompt, it schedules
one animation-frame focus to the end of the same editor instance. This runs after the prompt dialog's Radix
close autofocus, so the selected Chat composer keeps the keyboard cursor. The registry remains the single
editor owner; no focus ref or prompt-specific state is added to the dialog.

## 7. Compatibility and rollback

No persisted data or public API changes. The hook input gains one identity value if needed; all call sites are app-level and compile-time visible. Rollback is a single revert of the reveal coordinator, explicit session activation reveal, and prompt editor focus tests.
