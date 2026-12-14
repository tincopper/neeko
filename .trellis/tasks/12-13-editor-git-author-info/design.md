# Technical design: editor Git author information

## 1. Scope and architecture

Add a read-only Git blame data path and a CodeMirror editor projection:

```text
GitTransport (Local / WSL / SSH)
  -> common/git/operations/blame.rs
  -> git/commands/history.rs: get_file_blame
  -> features/git/api/gitApi.ts
  -> features/git/api/fileBlame.ts
  -> features/editor/hooks/useGitBlameEditor.ts
  -> features/editor/git-blame/ StateField + update listener + inline widget
```

The Git domain owns blame command construction and parsing. The editor domain consumes a small plain-data contract and owns the active-line rendering. No editor module parses raw Git output and no Git module imports CodeMirror.

## 2. Data contract

Add a shared `GitBlameLine` model with the fields needed by the product surface:

- `line`: 1-based source line number
- `commit_hash`: full commit hash
- `short_hash`: short commit hash
- `author`: author display name
- `author_email`: author email for tooltip detail
- `author_time`: ISO 8601 author timestamp
- `subject`: commit subject

The command returns a bounded `Vec<GitBlameLine>` for one repository-relative file. The frontend selects the current line from the returned map. The payload is bounded by the file line count and stays well below the 2 MB IPC limit for normal source files; oversized files are already excluded from the editor path.

Use `git blame --line-porcelain -- <file>` (without `-w` or other content-changing options) against the workspace root. Porcelain output preserves commit identity and author metadata while allowing repeated commit headers to be parsed deterministically. The parser must tolerate missing optional fields and skip malformed records rather than failing the entire editor.

Relative time is rendered in the frontend from `author_time` so the display updates without another IPC request. The full ISO timestamp and hash are used in the native tooltip.

## 3. Backend boundaries

- `common/git/operations/blame.rs` contains the transport operation and parser-facing orchestration.
- `git/commands/history.rs` adds a thin `get_file_blame` command: resolve the workspace target, validate the repository-relative file path with `validate_repo_relative_path`, then delegate.
- `common/git/operations/mod.rs`, `git/commands/mod.rs`, and `lib.rs` command registration are updated through their existing re-export/registration seams.
- Local, WSL, and SSH all call `GitTransport::run_git`; no direct process invocation is added.
- No cache is added in the first version. Blame is loaded only after the editor has a stable active line and is refreshed after a valid disk baseline changes.
- The command returns an empty vector for a file that cannot be blamed because it is untracked or has no committed history when Git reports that condition; transport and validation failures remain errors for the frontend to handle as hidden state.

## 4. Editor projection

Create a stable `git-blame` extension pack:

- `gitBlameField`: stores the latest `ReadonlyMap<number, GitBlameLine>` or equivalent immutable array.
- `setGitBlameEffect`: updates the field; data never enters `useEditorExtensions` dependencies.
- `gitBlameActiveLineListener`: an `EditorView.updateListener` reacts to `selectionSet`, `docChanged`, and external baseline changes. It sends the current 1-based line through a stable callback/ref to the hook scheduler.
- A `Decoration.widget` / `WidgetType` renders only at the end of the active line. The widget is inline, non-editable, `aria-hidden`, and carries a `title` containing subject, author email, full timestamp, and short hash.
- The extension clears the field/effect when the hook is disabled or the tab is dirty/external-modified. It does not render when the active line has no blame record.

The active line is the sole rendered line. When selection changes, the hook may fetch the corresponding line lazily; the existing full-file response map allows a local lookup after the first fetch. The widget is replaced by CodeMirror decorations, so the old line cannot retain stale metadata.

## 5. React hook and lifecycle

`useGitBlameEditor` is composed in `FileEditor` beside `useGitChangeEditor` and receives:

- `enabled` derived from source-editor eligibility and `!tab.isDirty && !tab.externallyModified`
- `projectId`, `filePath`, `projectRoot`, `worktreePath`
- `editorViewRef`, `editorViewEpoch`
- a stable view of the current tab baseline state

The hook derives the workspace-relative path using the existing `fileRef`/`workspaceRootOf` helpers. It listens to existing `file-changed`, `git-status-snapshot`, and `git-changed` signals only as invalidation triggers after the file is clean. It uses a generation token so a response for an old tab, file, workspace, or dirty state cannot dispatch blame into the current view.

On save or reload, the tab transitions back to a clean baseline and the hook reloads blame. On dirty or externally modified transitions, it clears the decoration immediately and cancels/invalidates pending reads. `handleKeepEdits` remains hidden until a later save establishes a new disk baseline.

To avoid per-keystroke work, the active line changes do not cause a full React extension reconfiguration. The hook may fetch once per clean file view and update only the active-line decoration through a field effect or stable listener.

## 6. Presentation

- Main text: `Author · relative time`, rendered after the active line with muted editor UI styling.
- Tooltip: `<subject> — <author> <email> · <ISO time> · <short hash>`.
- Long author names and subjects are ellipsized in the widget; the native title retains complete values.
- CSS lives in `src/styles/components/editor.css` with existing font and text tokens. No inline static styles.
- Widget does not change document content or line wrapping beyond the normal inline decoration behavior; if the line is too narrow, it is visually clipped/ellipsized.

## 7. Error and edge behavior

- Empty result, untracked file, unborn repository, malformed blame line, or command error clears/hides the widget.
- A stale successful response is ignored by generation and workspace/file identity checks.
- The feature is read-only and has no new event name. Existing event constants remain the only invalidation source.
- If `author_time` cannot be parsed for relative display, show the author only and retain the raw timestamp in the tooltip.

## 8. Test design

Backend parser tests cover multiple commits, repeated commit headers, renamed paths, multiline subjects, malformed/incomplete records, and empty output. A transport operation test asserts the exact `git blame --line-porcelain` argv and repository-relative path.

Frontend tests cover the API wrapper, relative-time formatting, active-line widget visibility, selection changes, dirty/external gates, clear-on-error, and stale response suppression. Existing `gitChange` and editor extension identity tests remain unchanged except for composition wiring assertions.

## 9. Trade-offs

- Full-file porcelain once per clean file is simpler and avoids one IPC request per cursor move. The feature is restricted to source editor files and the payload contains metadata per line, so the first implementation accepts this cost.
- Blame is hidden while dirty/external-modified instead of attempting a diff-aware line map. This guarantees correctness and follows the confirmed product choice.
- No cache is introduced. The hook owns a view-local response and invalidates it on workspace/file/baseline changes; a measured repeated-load problem can later add a backend cache without changing the editor contract.
