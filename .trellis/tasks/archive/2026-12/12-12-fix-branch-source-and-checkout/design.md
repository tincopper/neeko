# Design — structured branch refs and tracking checkout

## 1. Root cause and first-principles model

A Git branch is identified by its ref namespace and its name. The slash inside a branch name is ordinary data:

```text
refs/heads/feature/login
refs/remotes/origin/feature/login
```

The current IPC shape erases the namespace and leaves only strings. The frontend then reconstructs the lost fact with `name.includes('/')`, which cannot distinguish the two refs above. The same erased fact is also used as a checkout command, so a display label such as `origin/feature/login` becomes an accidental command rather than an explicit user intent.

The replacement keeps one structured value from Git discovery through rendering and checkout:

```text
GitBranchRef =
  { kind: "local", name }
  | { kind: "remote", remote, name }
```

The `name` field is always the branch name within its namespace. `remote/name` is a display or Git ref projection, never the identity source.

## 2. Wire contract

Add a serde tagged enum in `src-tauri/src/common/types.rs` and a matching TypeScript discriminated union in `src/shared/types/git.ts`:

```rust
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GitBranchRef {
    Local { name: String },
    Remote { remote: String, name: String },
}
```

```ts
export type GitBranchRef =
  | { kind: 'local'; name: string }
  | { kind: 'remote'; remote: string; name: string };
```

`GitInfo.branches` and `GitBranchInfo.branches` become `GitBranchRef[]`. The field name stays `branches` so the change is explicit at the existing read boundary and all consumers are compile-time visible. No second legacy `string[]` field is kept.

This is an in-memory IPC contract, not persisted session data. Frontend and Rust ship together, so no persisted migration is required. Rust and TypeScript comments must stop calling the list “local branches” and describe it as local plus remote-tracking refs.

## 3. Backend read path

`RepoLayout.branches` becomes `Vec<GitBranchRef>`. Replace the string merge function with one shared pure constructor used by both Local git2 and WSL/SSH shell parsing:

- every local ref becomes `GitBranchRef::Local { name }`;
- every valid `refs/remotes/<remote>/<name>` becomes `Remote { remote, name }`;
- `<remote>/HEAD` symbolic refs are skipped;
- nested branch names after the remote prefix remain intact (`feature/login`, `release/v2`);
- local and remote refs with the same short name are both retained in the backend fact set;
- malformed or empty remote ref names are ignored by the parser rather than fabricated.

The parser owns ref namespace interpretation. The UI owns presentation filtering. This prevents the backend fact contract from silently dropping a real remote ref merely because a local branch currently has the same short name.

The helper must be used by:

- `common/git/local/branch.rs` for Local git2 discovery;
- `common/git/parsers/layout.rs` for shell `for-each-ref` discovery;
- `common/git/operations/info.rs` only through the shared `RepoLayout` result.

The parser test matrix must prove Local and shell input produce the same structured refs.

## 4. Backend checkout path

Change the checkout API end-to-end to accept `GitBranchRef`:

```text
ProjectCommands.checkoutBranch(branch: GitBranchRef)
→ gitApi.checkoutBranch(workspace, branch)
→ invoke("checkout_branch", { workspace, branch })
→ command checkout_branch(branch: GitBranchRef)
→ operations::checkout_branch(branch)
```

The command layer only deserializes the target, resolves the workspace, delegates, and performs the existing status freshness closeout.

The operation dispatches on the enum:

- `Local { name }` runs the existing argv form `git checkout <name>`.
- `Remote { remote, name }` runs `git checkout --track -b <name> <remote>/<name>`.

All values remain separate argv entries through `GitTransport`; no shell string is assembled. A remote target whose local name already exists, is already checked out in another worktree, or whose remote ref is missing returns Git's error. It never falls back to detached checkout.

The remote target uses the branch's short name for the new local branch and the qualified `remote/name` only for the start point. This preserves nested names and establishes upstream tracking in the expected Git model.

## 5. Frontend identity and projections

Add one shared pure utility under `src/shared/utils/branchRef.ts`:

- `branchRefLabel(ref)` → local name or `remote/name` for display/copy;
- `branchRefKey(ref)` → stable collision-free favorite/React/ahead-behind identity;
- `isCurrentLocalBranch(ref, currentBranch)`;
- `isRemoteBranch(ref)` / `isLocalBranch(ref)` as typed predicates if needed.

The key format is owned by this utility. It must distinguish a local branch named `origin/foo` from the remote ref `origin/foo`; consumers must not hand-build equivalent keys.

`useBranchDisplay` becomes the single app-facing derivation point:

- receive structured refs from `GitInfo`;
- filter occupied worktrees only when `ref.kind === 'local'`;
- suppress a remote candidate whose short name already has a local ref, preserving the current no-duplicate selection behavior while keeping the full backend fact set;
- expose structured `availableBranches` and local-only names for worktree creation;
- build ahead/behind under `branchRefKey({ kind: 'local', name: displayBranch })`;
- expose favorite keys and a toggle that writes the new key format.

Legacy favorite strings are read as aliases for the current ref label. On toggle, the alias is removed and the structured key is written. This preserves existing favorites where the old string is unambiguous and prevents future local/remote collisions. The task does not create a second config owner or add a new persistence path.

`BranchSwitcherPanel` receives `GitBranchRef[]` and groups by `kind`:

- one Local section;
- one Remote section per actual remote, in first-seen order;
- local `feature/login` stays Local;
- `Remote (origin)` and `Remote (upstream)` are generated from data;
- item keys, favorite checks, current checks, ahead/behind lookup, context-menu payloads, and checkout callbacks all use the structured ref.

The panel displays `branchRefLabel(ref)` and passes the ref object to actions. Search matches the derived label. Current state is true only for a local ref whose name equals the current branch.

Update `BranchInfo`, `BranchStatusBarWidget`, `BranchItem`, `useGitActions`, `branchContextMenuItems`, and the `ProjectCommands` type accordingly. The old `BranchDropdownContent` has no production consumer and should be removed from the shared barrel/file in this change so it cannot preserve a second slash-based implementation.

## 6. Worktree dialog and other consumers

The new-worktree dialog receives `localBranches: string[]`, derived from `GitBranchRef.kind === 'local'`. It never exposes remote refs as plain suggestions. Update `useGitDialogRequest`, project menus/items, `GitDialog`, and related types/tests.

All branch metadata writers (`useSessionBootstrap`, `useLocalProjects`, `useGitStatusEventsSync`, `useRefreshGitInfo`) only copy the structured `branches` value into `GitInfo`. They do not derive or flatten it. `GitCommitPanel` continues to use the list length for its no-commit state.

## 7. Compatibility and trade-offs

- The IPC payload changes from `string[]` to a tagged union. This is intentional: retaining both shapes would create two sources of truth and allow the old heuristic to return.
- Existing local checkout behavior remains the same.
- Existing display behavior that hides a remote duplicate of a local name remains a frontend projection, while the backend now preserves all refs.
- Remote checkout is deliberately a new semantic behavior: it creates a local tracking branch. It does not silently preserve the old detached-prone string behavior.
- Remote refs are not fetched automatically. A remote branch must already exist in the local remote-tracking namespace.
- Favorites are an existing local store contract and are migrated through the shared key utility; no new persistence owner is introduced.

## 8. Test seams

Rust pure parser tests cover namespace extraction, nested names, multiple remotes, symbolic HEAD filtering, same-name local/remote retention, and Local/shell parity. Rust operation tests use a temporary repository and assert that a remote target creates the expected local branch and upstream config; a local target still checks out directly, and invalid/conflicting targets fail.

Frontend pure utility tests cover labels, keys, current checks, and legacy favorite aliases. `useBranchDisplay` tests cover worktree filtering, remote duplicate projection, local nested names, and structured ahead/behind keys. `BranchSwitcherPanel` tests assert dynamic sections and exact structured checkout/favorite payloads. Command factory/API tests assert the new IPC payload shape.
