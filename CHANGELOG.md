# Changelog

All notable changes to this project will be documented in this file.

## [1.0.22] - 2027-01-01

### 🚀 Features

- **live-sessions**: Observe conversation titles and bind daemon hooks
- **agent-hooks**: Report session titles from pi and omp
- **hooks**: Report session_started to rebind live session immediately

### 🐛 Bug Fixes

- **live-sessions**: Rank running sessions first in the sidebar
- **live-sessions**: Inherit the source row's updated_at when adopting
- **watcher**: Resync the file tree when notify reports Rescan
- **files**: Converge file tree refreshes on re-focus and re-entry
- **ci**: Drop removed theme feature and gate unix test import

### 🚜 Refactor

- **repo**: Split oversized modules and enforce 500-line budget

### 📚 Documentation

- **spec**: Sync title observation and hook attribution contracts

### 🧪 Testing

- **rust**: Replace wall-clock waits with deterministic sync
- **rust**: Finish wall-clock wait removal and empty the ratchet baseline
- **frontend**: Run pure-logic tests in the node environment
- **frontend**: Merge split component and hook test files

### ⚙️ Miscellaneous Tasks

- **task**: Archive 12-28-live-session-title-observation-callback and record journal
- **ci**: Drop the Rust coverage gate from CI
- **task**: Archive 12-30-file-size-governance and record journal

## [1.0.21] - 2026-12-27

### 🐛 Bug Fixes

- **live-sessions**: Rank sidebar sessions by most recent activity

### 🚜 Refactor

- **symbol-nav**: Drop the unreachable empty preview state
- **sidebar**: Share the foreground lookup and inline-rename state

### 🧪 Testing

- **symbol-nav**: Await the language pack instead of sampling it
- **work-items**: Pin the provider feed contract in one place

### ⚙️ Miscellaneous Tasks

- Release v1.0.21

## [1.0.20] - 2026-12-26

### 🚀 Features

- **session**: Restore open pages and active project on restart

### 🐛 Bug Fixes

- **live-sessions**: Keep agent sessions running on mid-turn Enter
- **sidebar**: Stop session row highlight from sticking

### 🧪 Testing

- **testing**: Replace wall-clock waits with deterministic control

### ⚙️ Miscellaneous Tasks

- **trellis**: Archive restore-open-pages task
- **trellis**: Archive claude-session-sidebar-status task
- Release v1.0.20

## [1.0.19] - 2026-12-24

### 🚀 Features

- **agent-chat**: Improve rendering, tool cards, restore and agent defaults
- **work-items**: Let Tasks fill the center area, and dedupe the preference primitives
- **editor**: Navigate external libraries and search workspace symbols
- **editor**: Stream comment translations per group with pending placeholders
- **editor**: Restore cached comment translations when editor view becomes ready
- **editor**: Surface comment translation failure diagnostics
- **quick-open**: Show file-type icons in the palette
- **editor**: Translate selected comments from the selection toolbar
- **agent**: Run comment translation in a sessionless turn
- **library**: Prefill prompt variables from their default
- **inputs**: Arbitrate inserts to the active input port
- **library**: Insert prompts into the active input

### 🐛 Bug Fixes

- **editor**: Stop comment translation blocks from breaking the cursor
- **file-drop**: Prioritize the active input over the composer

### 🚜 Refactor

- **updater**: Render update UI in English and dedupe components
- **editor**: Make the selection translate entry icon-only

### 📚 Documentation

- **spec**: Record center-area geometry and the preference primitives
- **spec**: Record external library navigation and locate contracts
- **workflow**: Fold session journal into archive commit
- **spec**: Record progressive comment translation contracts
- **spec**: Record comment translation cache restore contracts
- **spec**: Record comment translation failure diagnostics contracts
- **spec**: Record selection comment translation contracts
- **spec**: Record sessionless translation and block anchor contracts
- Record the active-input insert arbitration contract
- Add no-unnecessary-comments rule and prune stale spec content

### ⚙️ Miscellaneous Tasks

- **task**: Archive the tasks panel maximize task
- **task**: Archive editor external navigation tasks
- **task**: Archive 12-23-01-comment-translation-progressive and record journal
- **task**: Archive 12-23-02-comment-translation-restore and record journal
- **task**: Archive 12-23-03-comment-translation-diagnostics and record journal
- **task**: Archive 12-23-04-comment-translation-selection and record journal
- **task**: Archive 12-23-comment-translation-ux and record journal
- **task**: Archive 12-24-comment-translation-headless and record journal
- **task**: Archive 12-24-comment-translation-cursor and record journal
- **task**: Archive 12-24-comment-translation-headless-cursor and record journal
- **task**: Archive insert-current-active-input and record journal
- Release v1.0.19

## [1.0.18] - 2026-12-21

### 🚀 Features

- **agent**: Inject help-gated CLI flags from a --help probe
- **live-sessions**: Aggregate opencode tabs into one sidebar row
- **file**: Top-align create items in context menu and open new files

### 🐛 Bug Fixes

- **release**: Decode git output and write notes as UTF-8

### 📚 Documentation

- **spec**: Record opencode multi-tab live-session contracts

### ⚙️ Miscellaneous Tasks

- **task**: Archive 12-21-opencode-multi-tab-live-sessions
- Release v1.0.18

## [1.0.17] - 2026-12-21

### 🚀 Features

- **updater**: Aggregate changelog and redesign update dialog
- **git**: Add branch context menu with merge, rebase and push
- **live-sessions**: Persist dock-only surface so docked sessions stay out of the sidebar
- **console**: Add console and debug path links with external read-only support
- **runner**: Improve debug panel progress, console clear, history and duplicate-submit guard
- **lsp**: 外部库源码导航（注册表探针/导航链/Quick Open/External Libraries）
- **editor**: Improve completion and snippet workflow
- **dap**: Add debug attempt domain and data-driven rerun
- **dap**: Drive attempts through native build providers
- **dap**: Cut frontend debug over to operation attempts
- **dap**: Run debug operations in background

### 🐛 Bug Fixes

- **dap**: Make terminated status sticky and emit before cleanup
- **editor**: Clamp selection toolbar inside editor bounds
- **runner**: Dedupe debug history and queue same-name runs
- **agent**: Stop leaking Neeko session identity env to child spawns
- **agent-chat**: Serialize session acquisition and bind by generation CAS
- **lsp**: Support Windows local external roots
- **terminal**: Stop tab visibility from costing output, sessions or WebGL contexts
- **lsp**: Keep completion coordinates fresh on typing
- **dap**: Converge sessions when adapter exits or disconnects
- **editor**: Center gutter icons with line numbers
- **dap**: Rebuild native debug artifacts on rerun

### 🚜 Refactor

- **dap**: Unify debug operations behind attempt lifecycle

### ⚡ Performance

- **editor**: Cut WKWebView typing CPU and add perf guardrails
- Multiplex terminal drain and cut main-thread IPC work

### 🧪 Testing

- **debug**: Split session history tests

### ⚙️ Miscellaneous Tasks

- **task**: Archive 12-16-updater-changelog-dialog
- **task**: Archive 12-15-git-log-commit-context-menu
- **task**: Archive 12-16-git-branch-context-menu
- **task**: Archive 12-16-sidebar-docked-session-persistence
- **task**: Archive 12-16-console-debug-path-links
- **task**: Archive 12-16-debug-panel-ux
- **task**: Archive 12-17-perf-t7-render-compositing
- **task**: Archive 12-16-perf-main-thread-audit
- **task**: Remove moved T6 task directory leftovers
- **task**: Archive 12-17-external-roots-registry
- **task**: Archive 12-17-external-navigation-chain
- **task**: Archive 12-17-quick-open-external-files
- **task**: Archive 12-17-external-libraries-tree
- **task**: Archive 12-17-external-source-navigation
- **task**: Archive 12-18-neeko-session-id-env-leak
- **task**: Archive 12-18-agent-chat-session-acquisition-race
- **task**: Archive 12-19-terminal-hidden-lossless-drain
- **task**: Archive 12-19-terminal-reattach-repaint-selfheal
- **task**: Archive 12-19-debug-rerun-rebuild
- **task**: Archive 12-20-debug-operation-orchestrator
- **task**: Archive 12-20-debug-operation-frontend-cutover
- **task**: Archive 12-20-debug-operation-lifecycle
- Release v1.0.17

## [1.0.16] - 2026-12-15

### 🚀 Features

- **exec**: Add collect_with for env-carrying async collection
- **shared**: Anchor popovers through one placement rule
- **agent-chat**: Collapse completed turn summaries
- **agent-chat**: Queue prompts while a turn is running
- **live-sessions**: Keep dock-only sessions out of the sidebar
- **agent-chat**: Close tab sessions according to their surface
- **git**: Add file blame read path
- **editor**: Show current-line git blame
- **dock**: Scope window view state per project with dismissal lock
- **git**: Add bottom git log panel with ref tree and filters
- **git**: Add history rewrite commands for commit menu
- **git**: Add commit context menu to git log and history

### 🐛 Bug Fixes

- **git**: Keep the repo layout script inside POSIX sh
- **updater**: Check for updates when the window regains focus
- **updater**: Point the update entry arrow down
- **git**: Reuse the shared context menu in the branch panel
- **agent-chat**: Make session restore generation-safe
- **live-sessions**: Record the native session id for chat sessions
- **agent-chat**: Restore sidebar chat sessions from their native id
- **conversation**: Keep the clicked history row selected
- **agent-chat**: Highlight the most recently activated session
- **agent-chat**: Move keyboard focus with the active tab
- **ui**: Unify refresh button feedback
- **dock**: Preserve host visibility across workspace switches
- **agent-chat**: Restore explicit activation and composer focus
- **git**: Preserve branch ref sources across transports
- **git-ui**: Group branches by ref source
- **editor**: Hold snapshot writes and saves until IME composition settles
- **lsp**: Keep composing documents out of LSP sync and requests
- **editor**: Defer derived work while IME composition is active
- **editor**: Defer view-state publishing while IME composition is active
- **editor**: Hide empty hierarchy gutter
- **lsp**: Remove quick fix gutter column
- **file**: Resolve remote write paths against the workspace root
- **editor**: Keep open tabs in sync when a file is renamed
- **file**: Treat a missing tab space as a successful rename
- **agent-chat**: Show only the stop button while streaming an empty composer
- **agent-chat**: Follow streaming output instead of message count
- **editor**: Keep view state across unmount and hidden tabs
- **editor**: Share scroll snapshot policy across preview containers
- **git**: Flatten history search results and highlight matches
- **git**: Clean up history graph lines and row alignment
- **shared**: Measure context menu size and follow the pointer
- **debug**: Respect the panel dismissal veto when hydrating sessions
- **git**: Isolate commit message drafts per workspace

### 🚜 Refactor

- **agent-chat**: Wire restore and queue into the chat surface

### 📚 Documentation

- **spec**: Record the script dialect and fixture isolation
- **spec**: Record the automatic check trigger set
- **spec**: Record the popover placement and menu contracts
- **spec**: Record the agent chat restore and queue contracts
- **spec**: Record sidebar restore and focus contracts
- **state**: Document workspace dock reveal boundaries
- **git**: Document structured branch checkout contract
- **editor**: Document the IME composition boundary
- **editor**: Record the view-state publication boundary
- **frontend**: Record the sidebar surface visibility contract
- **spec**: Record git blame read path and gate
- **spec**: Record per-project window view state and dismissal lock
- **spec**: Record editor view state retention invariants

### 🎨 Styling

- **agent-chat**: Tighten message density and frame expanded blocks
- **editor**: Drop git change line backgrounds

### 🧪 Testing

- **git**: Run fixtures in a hermetic config environment

### ⚙️ Miscellaneous Tasks

- **task**: Archive 12-09-branch-panel-reuse
- **task**: Record the agent chat planning artifacts
- **task**: Record the agent chat restore follow-ups
- **task**: Archive the agent chat session experience tasks
- **guards**: Enforce shared refresh button usage
- **task**: Record refresh button implementation plan
- **task**: Archive 12-11-refresh-icon-button
- **task**: Archive prevent-agent-chat-auto-open
- **task**: Archive fix-branch-source-and-checkout
- **task**: Add the editor IME lag task records
- **task**: Record the view-state publication follow-up
- **task**: Archive the editor IME lag tasks
- **task**: Record sidebar session surface visibility
- **task**: Archive 12-13-sidebar-session-surface-visibility
- **task**: Record editor git author info
- **task**: Archive 12-13-editor-git-author-info
- **task**: Archive 12-14-opened-file-rename-tab-identity
- **task**: Archive 12-14-project-ui-scope
- **task**: Archive 12-15-editor-view-state-retention
- **task**: Archive 12-15-git-log-panel
- Release v1.0.16

## [1.0.15] - 2026-12-09

### 🚀 Features

- **lsp**: Add interface ↔ implementation navigation contract
- **editor**: Jump between interface and implementation (P1)
- **editor**: Add gutter hierarchy lens and cursor hint (P2)
- **editor**: Show the implementation count inline at the end of the line
- **editor**: Redesign the selection AI popover with dispatch targets
- **project**: Create non-local projects through a single backend entry
- **git**: Parse porcelain v2 as one consistent work-status snapshot
- **lsp**: Separate server-internal noise from actionable failures
- **live-sessions**: Hide the unverified status dot in the sidebar

### 🐛 Bug Fixes

- **release**: Keep Cargo.lock inside the release commit
- **lsp**: Project navigation capabilities from the initialize result
- **editor**: Locate a declaration by its name, not its keyword
- **editor**: Decide the hierarchy role from the symbol kind
- **editor**: Draw breakpoints in the line-number slot, not a column
- **editor**: Place breakpoints only where code can run
- **status-bar**: Let consumed Escape close nothing extra
- **connection**: Derive ssh groups and credentials from the environment
- **git**: Probe remote work trees through the transport
- **ssh**: Wait for exit-status before closing a channel
- **ssh**: Start the remote shell from argv instead of typing into the tty
- **editor**: Drop the empty agent row and move split controls to the tab bar
- **files**: Let find report entry types so remote subdirectories stay directories
- **lsp**: Disable decompiled-source references for jdtls

### 🚜 Refactor

- **editor**: Give the hierarchy lane its own column right of the line numbers
- **editor**: Move the comment syntax table into a language module
- **editor**: Extract the debounced syntax-tree refresh
- **editor**: Stop exporting breakpoint internals from the facade
- **git**: Return "not a repository" as an answer, not an error
- **shared**: Drop the unused status-dot hover hint

### 📚 Documentation

- Describe the four-file version sync in the release flow
- **spec**: Record the hierarchy lens contracts learned on the device
- **task**: Record the device-verified fixes in the plan
- **spec**: Record selection AI, delivery and model catalog contracts
- **spec**: Record the single-existence and credential contracts
- **spec**: Record the SSH connection reuse contract
- **spec**: Record the git read-path snapshot boundary
- **spec**: Record capability-gated server defaults
- **spec**: Record the settings and observation contracts
- **spec**: Record the status-dot projection contract

### ⚡ Performance

- **agent**: Share model catalog requests across consumers
- **ssh**: Reuse authenticated connections across commands
- **git**: Read workspace status in one call instead of three
- **git**: Fetch repository structure in one round trip

### ⚙️ Miscellaneous Tasks

- **task**: Archive 12-04-editor-interface-impl-nav
- **task**: Archive 12-07-editor-selection-ai-popover
- **task**: Close out both remote-project tasks
- **task**: Archive 12-08-ssh-connection-pool
- **task**: Archive 12-07-connection-project-existence
- **task**: Archive 12-08-git-read-snapshot
- **task**: Archive 12-08-jdtls-defaults-ownership
- **task**: Archive the lsp observability batch
- Release v1.0.15

## [1.0.14] - 2026-12-04

### 🚀 Features

- **editor**: Uncontrolled document, render isolation and typing feel

### 🚜 Refactor

- **dap**: Retire the self-written Java debug host

### ⚙️ Miscellaneous Tasks

- **task**: Archive 12-03-retire-java-host-backend
- **task**: Archive 12-01-lsp-failure-attribution
- **task**: Archive 12-02-live-session-new-conversation
- **task**: Archive 12-03-agent-command-detection
- **task**: Archive 12-03-in-app-updater
- Release v1.0.14

## [1.0.13] - 2026-12-03

### 🚀 Features

- **sidebar**: Drop the session count from project rows
- **sidebar**: Highlight only the active project (H1)
- **work-items**: Gate mount fetches on panel visibility
- **center**: Split the center into workspace and tasks panels
- **work-items**: Rework board density and persist the selection
- **worktree**: Keep a unit's sessions when it is removed or renamed
- **team**: Let members run in a same-repo worktree, tag member history
- **runner**: Save dirty workspace files before run and debug
- **runner**: Support concurrent debug sessions per project
- **runner**: Bind debug toolbar actions to IntelliJ IDEA keys
- **markdown**: Show a language icon in the fenced code block header
- **integrations**: Add Linear credentials and a GitLab MR provider
- **integrations**: Expose provider status and CLI probes to the frontend
- **settings**: Add a global Integrations page for provider connections
- **work-items**: Render the PR detail as a conversation, not a fact list
- **work-items**: Refresh a stored run snapshot in place
- **work-items**: Dispatch a work item to a new team
- **terminal**: Type an initial prompt into a launched agent TUI
- **work-items**: Dispatch work items to teams from the detail pane
- **work-items**: Drive the stage machine from execution events
- **agent-team**: Give step events a stable id and a page cursor
- **work-items**: Open the original transcript of a single run
- **settings**: Ask once before writing agent CLI configs, and move the switch
- **live-sessions**: Add evidence arbitration as a pure function
- **live-sessions**: Carry a turn coordinate and derive observation sources
- **live-sessions**: Report unknown instead of guessing, and never infer completion
- **live-sessions**: Ask the OS which process is in the foreground
- **agent-hooks**: Write the user's session name back to the CLI
- **guards**: Catch platform-only std::os paths on any host
- **live-sessions**: Learn a row's agent from the typed launch command
- **updater**: Add in-app update checks and restart-based install

### 🐛 Bug Fixes

- **git**: Stop bounding worktree add/remove by the 30s wall clock
- **git**: Treat an unregistered worktree removal as success
- **git**: Skip the window focus listener outside Tauri
- **dock**: Drive center takeover from app-view transitions
- **debug**: Render pre-session failure evidence in the console pane
- **lsp**: Probe the Go toolchain instead of `gopls --version`
- **lsp**: Pump window/logMessage into the attempt log
- **lsp**: Don't wrap non-numeric versions in v
- **java**: Refuse stale or placeholder class artifacts (R1-R6)
- **editor**: Debug stop-line highlight survives git line background
- **editor**: Drop the bottom change-color underline on the debug stop line
- **panels**: Make bottom panels a single-slot owner with per-project memory
- **markdown**: Collapse the fenced code block into a single frame
- **work-items**: Give the card title the full first line
- **work-items**: Read single-run status from the live-session authority
- **work-items**: Stop calling a dead session a finished run
- **work-items**: Tell the user what to do when the transcript entry is grey
- **live-sessions**: Re-arbitrate whenever the observations change
- **live-sessions**: Make the running claim expire in two seconds
- **live-sessions**: Let only edges advance the turn, and only plain shells speak
- **lsp**: Key events by constant names and payload identity
- **lsp**: Fail fast, attribute errors, and stop retrying spawns
- **live-sessions**: Rebind conversation when the CLI starts a new one
- **platform**: Widen the ioctl request without upsetting clippy on linux
- **platform**: Keep the pty fd inside the foreground adapter
- **live-sessions**: Hide the unknown status dot on tabs
- **editor**: Take the tab icon's agent from the live snapshot
- **platform**: Mark the linux updater install mode as must use
- **release**: Build the macOS app bundle so updater artifacts are produced

### 🚜 Refactor

- **ui**: Add raised toggle group variant and xs button size
- **app**: Unify center state judgments into one hook
- **work-items**: Share the GitHub source preference across domains
- **work-items**: Drive every provider through one read-path skeleton
- **file**: Keep the files panel header on the project identity
- **team**: Extract team launch orchestration into launch.rs
- **work-items**: Draw the tasks panel with surfaces instead of rules
- **work-items**: Group the run-row actions into one icon zone
- **live-sessions**: Let arbitration judge and delete the one-way gate

### 📚 Documentation

- **spec**: Record the worktree long-op timeout and idempotency contract
- **spec**: Record the path-shape assertion pitfall for Windows CI
- **spec**: Record the unspecified-iteration-order assertion pitfall
- **spec**: Record the unit teardown, rename and team retarget contracts
- **trellis**: Record the density acceptance and repoint archived task paths
- **frontend**: Document the run/debug save gate contract
- **spec**: Record the multi-session debug contracts
- **guards**: Forbid repo-wide search from scanning build outputs
- **spec**: Record the external provider domain and provider preference
- **spec**: Record the team dispatch contracts
- **spec**: Record the surface drawing rules and the run-status contract
- **spec**: Record the run-row action zone
- **spec**: Record the work-item state machine contract
- **task**: Record the execution-history design review
- **spec**: Record the step-event read surface and its cursor
- **task**: Plan an evidence-based session state model
- **spec**: Record the foreground-process-group source and archive both tasks
- **spec**: Record the two source rules this area keeps relearning
- **spec**: Record the updater domain and restart path

### 🎨 Styling

- **work-items**: Tighten the tasks panel and dialog hierarchy

### 🧪 Testing

- **team**: Compare resolved objects instead of path spellings
- **watcher**: Assert drain semantics instead of a plan-order count
- **runner**: Cover build freshness and pre-launch short circuits
- **agent-team**: Pin the member-detail event shape

### ⚙️ Miscellaneous Tasks

- **merge**: Bring main into feat-team with the mainline as the baseline
- **merge**: Land the team container sidebar and team work on main
- **trellis**: Record the runner failure contract task tree
- **trellis**: Record java artifact guard acceptance
- **task**: Archive 11-22-java-artifact-guard
- **task**: Archive 11-22-debug-console-visibility
- **task**: Archive 11-22-runner-failure-contract
- **merge**: Land the runner failure contract work into main
- **trellis**: Record the worktree teardown task
- **task**: Archive 11-23-worktree-teardown-clears-sessions
- **task**: Archive 11-17-team-panel-density
- **task**: Archive 11-20-team-container-sidebar
- **task**: Archive 10-30-multi-agent-orchestration
- **task**: Add run/debug preflight task plans
- **task**: Archive 11-24-save-before-run-debug
- **task**: Record run/debug build freshness verification
- **task**: Archive 11-24-run-debug-build-freshness
- **task**: Archive 11-24-automatic-compile-run-debug
- **task**: Archive 11-24-debug-console-running-function-switch
- **merge**: Land the multi-session debug work into main
- **task**: Archive 11-25-debug-toolbar-shortcuts
- **task**: Archive 11-25-bottom-panel-exclusive-per-project
- **task**: Archive the 11-26 integrations tasks
- **task**: Archive 11-29-execution-history
- **task**: Archive 11-26-task-dispatch-execution
- **task**: Archive 07-26-unified-task-hub
- **task**: Archive 07-26-ui-design-audit
- **task**: Archive 11-29-agent-hooks-consent
- **task**: Archive the level-versus-edge task
- **task**: Archive 12-01-lsp-event-name-constant
- **guards**: Raise the frontend lint budget to cover cold caches
- **task**: Archive 12-02-cli-session-rename-writeback
- **task**: Record the agent-command-detection task
- Release v1.0.13

## [1.0.12] - 2026-11-13

### 🐛 Bug Fixes

- **conversation**: Serialize tests that reset the scan cache
- **lsp**: Close every server through one protocol-compliant sequence
- **shutdown**: Run the process reaper after graceful teardown
- **lsp**: Carry the declared request timeout to the client
- **lsp**: Classify request failures instead of restarting the server
- **lsp**: Keep open documents across a restart
- **lsp**: Bound IPC responses and tighten two contract gaps
- **lsp**: Judge the installed binary where it actually lands
- **file-drop**: Deliver dropped paths through insert ports

### 📚 Documentation

- **spec**: Record the process-global state serialisation gate
- **spec**: Record the single close sequence and the reaper phase
- **task**: Record the LSP close protocol task and the audit backlog
- **spec**: Record request-level vs session-level LSP failures
- **task**: Record the LSP request channel task
- **spec**: Record the two document-registry operations
- **task**: Record the LSP document identity task
- **spec**: Record the LSP IPC budget and the dropped capability claim
- **task**: Record the LSP cross-layer contract task
- **spec**: Record where downloaded LSP servers are judged
- **task**: Record the LSP install lifecycle task
- **spec**: Record the insert-port model for dropped content
- **task**: Record the file-drop insert port task
- **spec**: Record the child-registry serialisation and event-based waits

### 🧪 Testing

- **shared**: Pin the LSP event names across the stack
- **executor**: Wait for events instead of polling sleeps

### ⚙️ Miscellaneous Tasks

- **task**: Archive 11-12-lsp-graceful-shutdown
- **task**: Archive 11-12-lsp-request-channel-integrity
- **task**: Archive 11-12-lsp-document-identity
- **task**: Archive 11-12-lsp-cross-layer-contracts
- **task**: Archive 11-12-lsp-install-lifecycle
- **task**: Archive 11-10-session-title-observation-pipeline
- **task**: Archive 11-12-file-drop-insert-ports
- Release v1.0.12

## [1.0.11] - 2026-11-12

### 🚀 Features

- **dock**: Compact the project list into island groups
- **dock**: Add status-bar project switcher and polish sidebar rows
- **guards**: Assert the merged Tauri window config
- **terminal**: Record and replay plain shell output on resume
- **terminal**: Pass resumeFrom when restoring a shell tab
- **conversation**: Read the real codebuddy and qoder transcripts
- **hooks**: Report where the topic text came from
- **live-sessions**: Stop rendering empty session titles
- **agent-team**: Add the team domain with a shared task board
- **agent-team**: Observe hook events and settle member identity
- **agent-team**: Expose team tools over MCP and block on team_wait
- **server**: Accept multiple tokens per auth gate
- **app-state**: Manage the team manager on boot
- **agent-team**: Gate spawn on an admission table
- **agent-team**: Add a fail-open hook entry
- **agent-hooks**: Fan out each hook event to an extra consumer
- **terminal**: Start sessions from an explicit argv with injected env
- **agent-team**: Spawn members and deliver messages to them
- **agent-team**: Start a team session around a pty lead
- **agent-team**: Reclaim expired leases from a timer
- **agent-team**: Read team state and pulse the panel
- **terminal**: Adopt a session the backend already started
- **agent-team**: Show the roster and the board in a dock panel
- **agent-team**: Reach the tool surface without touching user config
- **agent-team**: Show why a CLI cannot lead a team
- **agent-team**: Tell a spawned session that it is a team lead
- **agent-team**: Let a team declare who may join it
- **agent-team**: Configure the team while opening it
- **agent-team**: Coordinate a CLI team over a shared board
- **agent-team**: Add the team panel
- **ui**: Let the resize handle follow its group's orientation
- **agent-team**: Split the list page so both halves stay in view
- **agent-team**: Let the panel delete a closed team
- **work-items**: Add the local work item domain and execution records
- **work-items**: Add the work item store and IPC layer
- **work-items**: Add the Tasks panel with board, list and detail views
- **work-items**: Expose the Tasks panel in the dock
- **work-items**: Surface GitHub pull requests as a read-only provider
- **work-items**: Add relative time, surface layer discovery and filter utils
- **work-items**: Restyle board and list with island-aligned surfaces
- **app**: Give center views a single geometry owner
- **dock**: Make left-zone collapse a per-view property and add project Tasks entry
- **team**: Add persona roles and session-aware team model
- **team**: Redesign workspace with boards and role library
- **team**: Resume member sessions from native session ids
- **team**: Require assignees and bound spawned members to the board
- **agent-team**: Show assignee and owner in flow nodes with viewport controls
- **team**: Land task retry and reference-based hand-off
- **agent-team**: Validate a team name in a single place
- **agent-team**: Open a member's terminal after a resume
- **agent-team**: Rename a team from the list or the header
- **agent-team**: Name a team when creating it
- **agent-team**: Take member icons from the agent config
- **agent-team**: Fold the team header into two lines with a menu
- **agent-team**: Slim roster rows down to a two-line card
- **agent-team**: Compact the task board and cut card noise
- **agent-team**: Switch the team panel copy to English
- **live-sessions**: Expose session attribution and the team's unit identity
- **agent-team**: Own the team list in a store and filter member sessions
- **agent-team**: Show a team row under each workspace unit
- **agent-team**: Let the board tab own its view, drop the sidebar button
- **agent-team**: Cache team rosters per team behind the team pulse
- **shared**: Add a team row shape to SessionRow
- **team-sidebar**: Render teams as project-level container rows

### 🐛 Bug Fixes

- **editor**: Keep the dragged selection visible on changed lines
- **watcher**: Refresh file tree ignored marks on gitignore rule changes
- **window**: Start the macOS window maximized
- **agent-icon**: Keep the CLI fallback icon readable on dark themes
- **db**: Derive schema version from migration steps
- **sidebar**: Defer session listing and dedupe resumed rows
- **terminal**: Make the resume replay separator English
- **agent-team**: Record MCP injection as three modes
- **agent-team**: Refuse members that cannot reach the tool surface
- **agent-team**: Serialize the session envelope as camelCase
- **ui**: Keep font-size tokens when merging classes
- **agent-team**: Ask the lead question when listing leads
- **conversation**: Rescan agent when session cache misses
- **agent-hooks**: Stop fileless child sessions from faking parent completion
- **team**: Accept bearer credentials and wrap codex PTY input as paste
- **live-sessions**: Fence team member sessions out of sidebar lifecycle
- **agent-team**: Stop double-highlighting the unit and the team row
- **terminal**: Make attaching attach-only, never a substitute session
- **live-sessions**: Make a sidebar click switch the project too
- **agent-hooks**: Stop fileless child sessions from faking parent completion

### 🚜 Refactor

- **agent-icon**: Unify agent icon rendering in one component
- **sidebar**: Unify hover slots and streamline row status
- **agent**: Give agent facts and title verdicts one home
- **text**: Extract strip_ansi into common and cover private-mode escapes
- **terminal**: Return the created tab id from createTaskTerminal
- **conversation**: Resolve session scope from workspace identity
- **agent-team**: Drop the flow graph legend
- **live-sessions**: Group member sessions by team and keep unit rows lit

### 📚 Documentation

- **spec**: Record the gitignore full-refresh contract in W2
- **spec**: Document the platform window config merge
- **spec**: Record the AgentIcon layering and injected dialog
- **task**: Add the agent icon unification task artifacts
- **skills**: Align neeko-check with 17 red lines
- **task**: Add terminal resume history replay planning artifacts
- **spec**: Document the plain shell history log contract
- **task**: Record the final resume replay design
- **task**: Archive the terminal resume replay task
- **spec**: Document the title ladder and the shared noise pipeline
- **task**: Record the session title observation pipeline
- **task**: Plan the event observation attribution task
- **task**: Plan the multi-agent merge with mainline as the baseline
- **trellis**: Record the team domain contracts
- **trellis**: Record the connector prerequisites
- **trellis**: Record the team execution contracts
- **trellis**: Record the team entry, admission and lease contracts
- **trellis**: Record the team panel contracts
- **trellis**: Record the injection gears and the picker contract
- **agent-team**: Record the contracts and the review findings
- **work-items**: Settle the MVP scope and the execution ladder
- **agent-team**: Hand the declarative flow executor over to work items
- **spec**: Capture the work items domain and store contracts
- **work-items**: Record the provider milestone and what is left
- **spec**: Record center frame, surface layering and copy language rules
- **team**: Add UI interaction research and prototypes
- **team**: Document personas, navigation and session recovery
- **spec**: Record the fileless child-session gate
- **spec**: Record team board, session, and interaction contracts
- **spec**: Record team rename, name rules and the icon source
- **spec**: Record the team panel density contract
- **spec**: Record the three team member session guards
- **spec**: Record the sidebar team entry contract
- **spec**: Record that attaching is attach-only
- **spec**: Record that a sidebar click switches the project too
- **spec**: Record that tab navigation state lives in tab data
- **spec**: Record container rows and the single current-row derivation
- **spec**: Record the fileless child-session gate

### 🧪 Testing

- **watcher**: Attribute sink events to their unit
- **watcher**: Run the service-layer suites without OS watchers
- **agent-team**: Centralise the team fixtures
- **work-items**: Pin coverage floors for the new modules
- **work-items**: Run DOM-free tests in the node environment
- **work-items**: Add guardrails for surfaces, copy language and toolbar
- **work-items**: Align existing specs with the new layout and copy

### ⚙️ Miscellaneous Tasks

- **gitignore**: Untrack committed pycache bytecode
- **task**: Archive 11-08-agent-icon-unify
- **task**: Archive 11-11-event-observation-attribution
- **build**: Keep only the rlib crate type and trim dev debug info
- **guards**: Register team invariants and document a projection exception
- **trellis**: Record the multi-agent orchestration task
- **lint**: Register work-items in the import firewall
- **merge**: Bring multi-agent into feat-team with the mainline as the baseline
- **task**: Record the merge commit on the merge task
- **task**: Archive 11-11-merge-multi-agent-into-feat-team
- **tasks**: Seed planning artifacts for handoff and task actions
- **task**: Archive 11-13-team-task-assignee-and-graph
- **task**: Archive 11-11-team-session-resume
- **task**: Archive 11-12-codex-member-mcp-and-submit
- **task**: Archive 11-13-team-task-actions
- **task**: Archive 11-13-team-handoff-by-reference
- **trellis**: Update team panel density task notes
- **trellis**: Record the team session lifecycle task
- **trellis**: Archive the team session lifecycle task
- **trellis**: Record the sidebar team entry task
- **trellis**: Archive the sidebar team entry task
- **trellis**: Archive the attach-only terminal task
- **trellis**: Archive the sidebar project switch task
- **trellis**: Archive the board view memory task
- **trellis**: Record the team container sidebar task
- **guards**: Raise the test_fe budget to match its measured cost
- **changelog**: Skip journal-record commits
- Release v1.0.11

## [1.0.10] - 2026-11-06

### 🚀 Features

- **terminal**: Auto-hide the xterm scrollbar and make it translucent
- **theme**: Add per-theme code foreground token
- **markdown**: Colour inline code instead of a background chip
- **conversation**: Parse block-array transcripts with one shared extractor
- **conversation**: Page transcript retrieval under the IPC payload budget
- **conversation**: Assemble paged transcripts in the webview API layer
- **conversation**: Serve transcript stats, search and clipboard export from Rust
- **conversation**: Load transcripts on demand in the viewer
- **agent-chat**: Resume pi native sessions as live chat
- **guards**: Pin import-firewall coverage to the filesystem
- **conversation**: Delete history sessions via a three-state capability
- **conversation**: Read opencode v2 storage while keeping v1
- **paths**: Isolate versioned databases via NEEKO_DB_DIR
- **agent-chat**: Address chat sessions by workspace instead of project id
- **guards**: Enforce workspace addressing on addresses and command bodies
- **git**: Own the workspace unit scope as an identity rule
- **guards**: Reject address-optional command signatures
- **conversation**: Scope session listing by workspace unit
- **agent-chat**: Address the restore list by the tab workspace
- **live-sessions**: Add the session registry and wire both producers
- **live-sessions**: Add the client snapshot store and version bridge
- **sidebar**: List live sessions under each workspace unit
- **live-sessions**: Track when users engage sessions
- **sidebar**: Reveal engaged live sessions
- **terminal**: Title sessions from first user input
- **hooks**: Surface inactive CLI hooks
- **live-sessions**: Restore and background-run sessions from a sidebar row
- **live-sessions**: Track CLI-reported status and keep closed tabs alive
- **live-sessions**: Delete a session through the composition root
- **live-sessions**: Delete a sidebar session with confirmation
- **sidebar**: Rename and delete a session from its row
- **layout**: Make dock placement the single source of truth
- **layout**: Show a drag preview and keep keyboard focus on the icon
- **dock**: Dock new agent chats and resume sessions from the icons
- **dock**: Keep the toolbar for feature entries, not for the host container
- **dock**: Make the Terminal entry a plain shell, not an agent launcher
- **live-sessions**: Persist sidebar rows across restarts
- **guards**: Machine-check the config owner singleton and projection
- **live-sessions**: Isolate the title source and decouple visibility
- **guards**: Machine-check platform-independent assets and identity modules

### 🐛 Bug Fixes

- **terminal**: Drop the 14px overview-ruler reserve in addon-fit
- **ui**: Equalize content insets with per-element scrollbar compensation
- **conversation**: Align message counts with the rendered transcript
- **lint**: Close feature-firewall coverage gaps (agent-chat, search)
- **agent-chat**: Reclaim spawned pi processes when the handle drops
- **agent-chat**: Stop caching a failed capability query as "unsupported"
- **ui**: Settle store-driven confirmations as confirmed
- **conversation**: Include the sqlite wal sidecar in the scan fingerprint
- **live-sessions**: List a session only once it has a name
- **live-sessions**: Hold completed CLI status
- **db**: Drop the hardcoded schema version assertion
- **sidebar**: Drag only from the project header, and stop claiming keyboard drag
- **sidebar**: Drop the project header row background
- **projects**: Hide the list scrollbar instead of compensating it
- **dock**: Scope the Terminal entry to the slot it sits in
- **dock**: Keep the guide page when a tab docks right
- **dock**: Derive dock zone visibility from content
- **logger**: Keep third-party traversal noise out of the log file
- **git**: Release must never move a version floor backwards
- **dock**: Light tab-kind icons only for their own bar
- **ui**: Keep full text while typing an inline rename
- **live-sessions**: Limit session highlight to the active workspace
- **agent-hooks**: Stop sub-agents from faking parent completion
- **git**: Compare identity parts by hand, not with host Path
- **paths**: Derive the db-dir override fixture from tempdir
- **agent-hooks**: Make template anchors independent of checkout line endings

### 🚜 Refactor

- **conversation**: Extract conversation stats derivation
- **editor**: Drop word-level change marks
- **diff**: Drop inline word-diff spans
- **styles**: Share one CSS rule parser
- **editor**: Derive tab titles and status from the live snapshot
- **terminal**: Quote shell args and dedupe spinner titles
- **live-sessions**: Move lifecycle transitions out of the PTY producer
- **cli-hooks**: Remove the sidebar hook-health hint
- **git**: Single-source the auth-required outcome handling
- **projects**: Extract the push/pull console orchestration
- **agent-chat**: Reuse the shared scrollbar-hidden utility
- **git**: Decouple status readability from mounts
- **git**: Make the hot set the only mount declaration
- **config**: Single config owner, atomic theme projection
- **testing**: Give fixtures a cheaper path than a POSIX literal

### 📚 Documentation

- **readme**: Left-align comparison tables and inline the badges
- **trellis**: Record the scrollbar compensation contract
- **trellis**: Record the inline code foreground contract
- Record line-level-only change highlighting
- **conversation**: Record content-block contract and payload boundary
- **conversation**: Record on-demand loading and count alignment
- **spec**: Record the live session registry contract
- **spec**: Document live session engagement and hooks
- **live-sessions**: Record title admission, CLI status and restore
- **spec**: Record the new home of lifecycle transitions
- **spec**: Record the header, scrollbar and git-console decisions
- **dock-placement**: Plan the placement rework in three phases
- **spec**: Record the placement model and the dock contracts
- **dock-placement**: Record the session rule and close the plan
- **dock-placement**: Tick the delivery plan against what actually shipped
- **task**: Narrow C4 to hot-set reconcile
- **task**: Record the acceptance state of the status rework
- **task**: Close the convergence check, record the regression it found
- **task**: Plan persisted sidebar session list (round 5)
- **task**: Record sidebar persistence rounds 32-33
- **task**: Record round 34 of active-workspace highlighting
- **spec**: Record config ownership, atomic projection, visibility gating
- **task**: Record the config owner singleton task
- **spec**: Record title source isolation and the decision move
- **task**: Record the round-38 review fixes of the title task
- **spec**: Record the two causes of the sub-agent completion state
- **task**: Record rounds 39-40 of the title task
- **task**: Record the 5 open on-device checks before archiving
- **contributing**: Require English commit messages
- **spec**: Require assertions on the projection's downstream fan-outs
- **task**: Close AC6 and reconcile AC8 before archiving
- **spec**: Record the embedded-asset line-ending rule
- **spec**: Point the platform-independence rules at their machine checks

### 🎨 Styling

- **sidebar**: Drop the accent bar from the current session row

### 🧪 Testing

- **styles**: Guard inline code legibility and palette fit
- **styles**: Guard line-level change highlighting
- Add real-machine probes for pi resume and opencode storage
- **config**: Assert the title projection's terminal and agent fan-outs

### ⚙️ Miscellaneous Tasks

- **trellis**: Record conversation adapter audit sessions
- **trellis**: Record the on-demand loading sessions
- **trellis**: Record the pi chat resume task
- **trellis**: Record the ownership and cache-semantics fixes
- **trellis**: Record the conversation delete task
- **task**: Archive 10-30-conversation-delete
- **trellis**: Record the opencode v2 storage task
- **task**: Archive 10-30-pi-chat-resume
- **task**: Archive 10-30-opencode-v2-storage
- **task**: Archive 10-29-md-image-pdf-preview
- **trellis**: Record the workspace addressing task
- **trellis**: Record the workspace addressing review round
- **task**: Archive 10-30-workspace-address-everywhere
- **repo**: Ignore local Python bytecode
- **task**: Archive 11-03-dock-placement
- **task**: Archive 11-04-status-freshness-model
- **task**: Archive 11-04-drop-exclusive-mount
- **task**: Archive 11-04-frontend-single-writer
- **task**: Archive 11-04-watch-hub-single-stream
- **task**: Archive 11-04-git-status-observability
- **task**: Archive 10-31-live-sessions-title-status
- **journal**: Follow the reworded commit hashes and subjects
- **task**: Archive 11-06-config-owner-singleton
- Release v1.0.10

## [1.0.9] - 2026-10-29

### 🚀 Features

- **settings**: Add app version info viewer (About panel)
- **diff**: Add full-mode toggle and drag-select
- **app**: Confirm exit before closing the app
- **diff**: Add inline AI review bar with custom instructions
- **diff**: Adapt line-number column width to digit count
- **git**: Add stash panel and refs classification
- **clipboard**: Unify clipboard copy into a shared hook
- **git**: Add stash content viewing and apply/pop operations
- **editor**: Add in-page find/replace panel and VS Code-style breadcrumb
- **browser**: Support multi-select in element picker
- **file**: Support dragging directories to input fields
- **editor**: Confirm closing unsaved file tabs
- **watcher**: Add git meta change detection and module split
- **editor**: Cycle tabs via Ctrl+Tab MRU order
- **browser**: Add browser editor tabs with per-tab webviews
- **agent-chat**: Add multi-agent chat surface with resume support
- **agent-chat**: Polish chat UI with v4 borderless style and full markdown
- **agent-chat**: Reuse agent CLI icon across model pickers with broken-image fallback
- **task**: Enable interactive running task console input
- **browser**: Add close-page action and Cmd+W fix
- **terminal**: Bounded pump + credit-pull drain + binary IPC memory governance (08-25)
- **agent-chat,task**: Bound caches and output buffers to prevent unbounded growth
- **agent-chat**: Coalesce sequenced events into batches to cut WebKit eval cost
- **file**: File-tree git decoration completion + audit Warning/Nit fixes
- **editor**: Drag-based pin/unpin and pane-scoped tab creation
- **lsp**: Smoother go-to-definition with hover-aware jump affordance
- **git**: Strikethrough deleted files and Open File shortcuts
- **editor**: Add SVG and image preview, fix mermaid render id
- **editor**: Add read-only formatted JSON preview
- **scrollbar**: Implement auto-hide scrollbar with 3s delay
- **quality**: Add platform import guard and pre-dev checklist
- **project**: Add Clone from Git dialog with streaming progress
- **editor**: Overflow tab collection with dropdown for editor tab bar
- **editor**: Add AI document translation view with batch pipeline
- **terminal**: Webgl renderer self-heal with clearTextureAtlas and context-loss recovery
- **terminal**: Add long-poll drain transport
- **status-bar**: Add prompts shortcut inserting into terminal
- **editor**: Inline test run/debug actions with unified gutter
- **watcher**: Layer nested .gitignore rules
- **git**: Versioned status snapshot pipeline
- **file**: Stamp git status and virtualize tree
- **file**: Native ignored annotation, read-layer fallback and module restructure
- **file**: Deselect tree on blank or outside click
- **status-bar**: Move prompts ahead of console
- **editor**: Unified inline test run/debug pipeline with CodeLLDB
- **debug**: Lazy-expandable variables tree with full value inspection
- **editor**: Go unit test run/debug via unified pipeline
- **editor**: Inline test run/debug buttons
- **lsp**: Declare runnables client capability
- **editor**: Runnable detection and Go subtests
- **dap**: Follow the real stop location into library and JDK sources
- **dap**: Switchable Java debug backends (JDTLS / host)
- **git**: Simplify changes panel and block conflict commits
- **identity**: Close the identity grammar over virtual sources
- **dap**: Support breakpoint disable, mute-all and rerun
- **lsp**: Visualize diagnostics with rebuildable editor projection
- **lsp**: Surface session health with crash retry
- **lsp**: Add codeAction quickfix and diagnostic AI actions
- **lsp**: Add auto-import strategy auto/ask/never
- **editor**: Add context-aware Ctrl+Click references peek
- **editor**: Add line-level git change highlight (IDEA style)
- **editor**: Filter uninstalled agents from new-tab menu
- **keymap**: Default tab cycle to Alt+Left/Right like IDEA
- **git**: Unify discard entry and ensure post-write status freshness
- **guards**: Replace hand-copied guard lists with a self-registering scaffold
- **git**: Key git status by repository unit
- **git**: Cancel long git ops, stream to Console
- **guards**: Enforce invariants with a mechanism
- **exec**: Add a unified script-spawn path to the executor layer
- **git**: Drive changed files and ahead/behind from a refs-aware snapshot
- **guards**: Supervise external-command gates from a single declaration
- **watcher**: Stop watching ignored subtrees
- **guards**: Ban fragment-level platform gates in test code
- **watcher**: Gate push writes with revocable mount tickets
- **git**: Make pending a first-class activation outcome
- **scroll-memory**: Add identity-keyed scroll position memory
- **scroll-memory**: Wire panel scroll restore across the shell
- **guards**: Add WorkspaceSession addressing guard for git commands
- **terminal,agent-chat**: Wire agent input delivery and unify arbitration
- **guards**: Enforce arbitration single-source and terminal key mint
- **platform**: Add system-notify and private-file adapters
- **notification**: Add business-agnostic notification core domain
- **notification**: Project agent chat sessions into notifications
- **notification**: Add in-app notification UI and settings panel
- **agent-hooks**: Ingest external CLI agent sessions over loopback
- **guards**: Pin the notification dependency direction
- **agent-hooks**: Add OpenCode 2.x status reporter template
- **git**: Read conflict stages from index unmerged entries
- **git**: Render conflicted files in a three-side read-only view
- **guards**: Enforce the conflict read contract (A1-A6)
- **sidebar**: Show ahead count on worktree rows
- **agent-hooks**: Support multi-instance coordinates and content-addressed markers
- **git**: Resolve conflicts by writing whole sides or per-region splices
- **guards**: Add pnpm check:quick for the dev loop
- **editor**: Add a Copy action to the selection AI toolbar
- **platform**: Render hook shim commands and write user files atomically
- **server**: Add in-process HTTP gateway engine for C/S architecture
- **shared**: Add a generic persistent key-value cache
- **comment**: Extract, classify and translate source-code comments
- **comment**: Render translations as CodeMirror overlays
- **editor**: Wire comment translation into the editor
- **settings**: Add comment translation display mode and warm-up toggle
- **cache**: Add a generic key-value cache over neeko.db
- **cache**: Add a SQLite port for the generic cache store
- **comment**: Back the translation cache with SQLite
- **comment**: Split translation failures by cause
- **agents**: Single out one translatability rule for translation agents
- **settings**: Let translation pick an agent, a model and a display mode
- **agent**: Let the agent form configure ACP launch args
- **agent-chat**: Render ACP session config options
- **agent**: Let the form declare a model list command
- **agent**: Let Pi join Agent Chat over its private rpc protocol
- **agent**: Surface Pi tool calls and approvals in agent chat
- **agent**: Expose Pi's native session id so chat resume works
- **agent**: Let a chat transport override the executable and its args
- **agent**: Declare each transport's session-config capability once
- **agent-chat**: Render config controls from the capability bit
- **agent**: Let a chat session open without sending a prompt
- **agent-chat**: Keep the model picker and the session in sync
- **agent-chat**: Derive every model judgement from one availability union
- **agent-chat**: Show brand logos for DeepSeek and GLM models
- **agent-chat**: Expose picker selection to screen readers
- **agent-chat**: Show the model's provider next to its name
- **core**: Spawn a long-lived process with injected environment
- **agent**: Let the caller choose the model-discovery CLI args
- **agent**: Support both opencode 1.x and 2.x serve protocols
- **agent-form**: Edit chat launch as an argv list, not a single line
- **agent**: Report override state from the backend registry
- **agent**: Add agentStore as the single frontend read path
- **agent**: Rebuild chat transport plumbing around a registry
- **agent**: Lock builtin chat protocol to the factory definition
- **agent-chat**: Derive the chat agent list from the shared store
- **agent-form**: Split builtin and custom chat editing
- **settings**: Anchor agent edit forms inline and add row enable switches
- **agent-form**: Replace the chat enable checkbox with a three-state selector
- **agent-chat**: Report context usage from pi and acp
- **agent-chat**: Rework context meter with usage popover
- **agent-chat**: Add a dedicated brand icon
- **agent-chat**: Expose agent slash commands via list_agent_commands
- **agent-chat**: Add slash command and @ mention completion palette
- **agent-chat**: Highlight composer tokens via mirror layer
- **agent-chat**: Expose opencode slash commands via list_commands
- **agent-chat**: Replace mirror highlight with tiptap token editor
- **agent-chat**: Wire token composer and group the completion palette
- **dsh-neeko**: Add the interactive TUI runner on pi-tui
- **dsh-neeko**: Add a pi-compatible theme system with a windowed picker
- **dsh-neeko**: Add a pi-shaped status bar and session timing
- **dsh-neeko**: Wire slash commands to the live host registry
- **dsh-neeko**: Present tool calls as variant cards
- **dsh-neeko**: Highlight code blocks from theme tokens
- **dsh-neeko**: Open /model as a panel in the input slot
- **dsh-neeko**: Add a fullscreen mode where cards are clickable
- **dsh-neeko**: Add fold, failure and thinking support to the TUI
- **dsh-neeko**: Resume any session from a paged, titled list
- **dsh-neeko**: Render tool calls the way pi does
- **dsh-neeko**: Render the transcript the way pi's own components do
- **dsh-neeko**: Scroll the terminal's own scrollback, and route keys through a scope stack
- **dsh-neeko**: Give the TUI pi's terminal channels, keys, and startup screen
- **watcher**: Merge git-meta watching into the main stream
- **watcher**: Log applied exclusions and reload truncation
- **notification**: Deliver exact notification click-through on macOS
- **notification**: Wire the frontend click-through entry for macOS
- **agent-hooks**: Accept DSH reports without an install leg
- **settings**: Hide self-supplied sources from the CLI hooks list
- **dsh-neeko**: Report host events to Neeko over the hook ingest
- **guards**: Add UI style token guard and accent foreground eslint rule
- **tokens**: Add status-error alias, switch track token and design ladders
- **guards**: Enforce the src/styles layout rules
- **guards**: Flag text-accent usage in .ts files too
- **guards**: Add check_readme_claims to stop README drift
- **file**: Add range-readable binary byte channel
- **asset**: Add shared byte channel and single asset resolver
- **markdown**: Resolve images through the single asset entry
- **editor**: Preview images and PDFs in the file editor

### 🐛 Bug Fixes

- **markdown**: Stop internal link navigation crash and add global error guard
- **error-handling**: Route swallowed catches to log reporting
- **error-reporting**: Suppress toast for benign warnings
- **browser**: Make close and hide webview operations idempotent
- **heartbeat**: Remove auto-reload chain
- **events**: Guard unlisten against async listen race
- **app**: Restore native macOS edit shortcuts via predefined menu items
- **browser**: Make Esc reliably exit the element picker
- **editor**: Make Cmd+W reliably close the active tab
- **git**: Treat empty worktree path as project root
- **platform/menu**: Mark non-macOS stub as const fn
- **git**: Fix stale diff content not refreshing on file edits
- **git**: Pin line endings in git test repos
- **git**: Stop index-write self-feedback loop
- **lsp**: Decouple jump from probe single-flight, snapshot RSS
- **editor**: Bind cmd+click jump as CodeMirror extension
- **task**: Damp ResizeObserver feedback loop, mount only active console
- **app**: Mute benign ResizeObserver loop errors in global handler
- **terminal**: Eliminate race causing linkifier undefined error
- **terminal**: Drop redundant mut on reader flush closure
- **dock**: Restore persisted active panel id on rehydrate
- **lsp**: Resolve posAtCoords crash and promise leak
- **session**: Exit splash when bootstrap fails or times out
- **editor**: Restore editor scrolling broken by dnd shell wrapper
- **fonts**: Gate BTreeSet and Path imports to macOS for cross-platform build
- **git**: Close discard confirmation dialog on confirm
- **terminal**: Repair xterm scrollbar theme selectors on beta
- **lsp**: Send plain text fileContent from go-to-definition
- **library**: Show All instead of raw id in prompts toolbar
- **lsp**: Share install-progress event name via constant
- **editor**: Confirm unsaved changes on all tab-close paths
- **events**: Wrap all tauri unlisten calls with safeUnlisten
- **terminal**: Abort renderer when terminal disposed mid-load
- **diff**: Register highlight by language name, not file path
- **file**: Locate file in tree across lazy-loaded dirs
- **watcher**: Apply gitignore to linked worktree tree reads
- **ui**: Disable WebKit autocapitalize and add shared no-autocorrect props
- **editor**: Upgrade @codemirror/view to 6.43.11 to stop click scroll jumping
- **editor**: Fix caret misplacement after scrollbar drag and click
- **dap**: Resolve breakpoints after launch
- **editor**: Normalize module lookup paths
- **editor**: English logs and notifications
- **lsp**: Dispatch hover jdt links per view instead of per client
- **runner**: Scope debug session to the active project
- **debug**: Follow the stop location via generation guard and derived reveal
- **editor**: Warn once per out-of-range stop
- **identity**: Route same-file checks through the FileRef owner
- **guard**: Make the byte-assertion guard actually scan
- **task**: Resolve console link tab keyspace via resolveTabKey
- **project**: Clear editor tab spaces when removing a project
- **file**: Locate rescrolls when target is already selected
- **lsp**: Apply additionalTextEdits for snippet completions
- **lsp**: Drop jdtls capabilities we never implement
- **lsp**: Fetch deferred auto-import edits via completionItem/resolve
- **lsp**: Stop preselecting first quickfix menu row
- **lsp**: Stop surfacing machine-only diagnostic codes
- **lsp**: Normalize duplicate didOpen at the session boundary
- **lsp**: Stabilize diagnostic squiggles and quickfix delivery
- **file**: Strip directory chevron from drag ghost
- **editor**: Remove AI assistant toolbar button
- **git**: Keep collapsed untracked dir expansion in sync
- **git**: Decode C-quoted paths from git text output
- **git**: Keep read paths free of optional index locks
- **terminal**: Cite red line 5 instead of retired 支柱 12
- **git**: Split the mount predicate from the retry predicate in repo-unit sync
- **watcher**: Make mount_only idempotent for an already-mounted unit
- **lsp**: Reuse fileRef for the completion module path
- **lsp**: Build file uris with the drive-form third slash
- **test**: Cancel per-file pending timers instead of racing the teardown
- **dialogs**: Host store-driven dialogs globally
- **action-menu**: Open prompt dialogs in place
- **git**: Split path identity from its host form
- **git**: Reap git child trees on exit via shared kill action
- **clippy**: Unblock the Rust 1.99 must-use gate
- **git**: Run git through the executor instead of a hand-built shell
- **test**: Replace cross-callback zero asserts with reachability probes
- **dap**: Anchor Run/Debug path facts to the execution unit root
- **git**: Harden file diff state, cache and IPC
- **platform**: Gate watcher exclusion setter by target OS
- **lsp**: Host failure evidence on the session key
- **guards**: Judge platform cfg consumers per platform
- **test**: Tie temp fixtures to their owning tempdir
- Tighten the ticket guard, the A4 parser, and pending staleness
- **theme**: Keep claude modified status color distinct from untracked/deleted
- **terminal**: Address run root by workspace session
- **agent-chat**: Route question replies to the serve question endpoint
- **dev**: Wrap the macOS dev binary in a signed .app bundle
- **theme**: Decouple git file status colors from theme accent
- **agent-hooks**: Flatten single-element loop in template contract test
- **system-notify**: Document non-macOS try_deliver stub
- **search**: Resolve the search root from the active workspace
- **settings**: Serialise every config.json write through one queue
- **terminal**: Stop terminal layout garbling after tab switch
- **file**: Co-locate expansion state with the directory cache
- **cache**: Filter reads by version and enumerate keys from the backend
- **cache**: Write only changed keys and read the backend on load
- **comment**: Show the failure reason in every display mode
- **translation**: Keep the agent and its model in sync as one selection
- **test**: Serialize tests that mutate process env
- **pi-rpc**: Derive turn end reason from the settle payload
- **agent**: Route the out-of-session model catalog through the adapter
- **agent-chat**: Stop truncating model names and restore the selection highlight
- **agent-chat**: Gate config controls on option presence, not transport
- **agent-form**: Stop hiding a model-list conflict and dropping detection kind
- **input**: Block WKWebView ghost-text inserts from arrow keys
- **agent**: Strip ghost characters from config on save
- **dsh-neeko**: Migrate the bridge to dsh 0.2.x contracts
- **dsh-neeko**: Pin cordis to ~4.0.4 for the 0.2.x type surface
- **dsh-neeko**: Drop the stray nested workspace root causing duplicate types
- **dsh-neeko**: Make the model switch actually take effect
- **dsh-neeko**: List the model catalogue instead of caching a boot-time miss
- **dsh-neeko**: Fix the editor, spinner and exit paths
- **dsh-neeko**: Scroll the whole screen and keep panels where they are mounted
- **dsh-neeko**: Give the dock one stack entry so the transcript can grow
- **dsh-neeko**: Name the third screen state so the main screen is reachable
- **dsh-neeko**: Resolve a pi theme's omitted tokens through its fallback chain
- **dsh-neeko**: Declare dsh compatibility with engines.dsh, not a peer range
- **watcher**: Rank exclusion roots by cost before truncating
- **executor**: Register kill_tree spawns for exit convergence automatically
- **agent-chat**: Reap ACP and DeepSeek harness children
- **executor**: Align kill_action gate with its unix-only consumer
- **watcher**: Make the synthetic stream mirror both transports
- **ui**: Make switch track visible across themes and extract selection style
- **theme**: Replace hardcoded colors with semantic tokens
- **a11y**: Add focus-visible rings and align settings selected state
- **theme**: Recalibrate one-dark-pro surfaces to source palette
- **file-tree**: Keep selected row names readable in every theme
- **security**: Allow dot-prefixed segments in asset scope

### 🚜 Refactor

- **error-reporting**: Sink frontend error reporting to shared
- **diff**: Extract combined nav and review hooks
- **app**: Split dock wrappers and unify center view routing
- **app**: Split useAppShell/ProjectWorkspace and standardize deep imports
- **platform**: Extract macOS edit menu into platform adapter
- **agent**: Unify AgentConfig model and remove provider/plugin stack
- **agent,exec**: Hermetic opencode discovery and command existence checks
- **terminal**: Replace drain wake events with shared polling
- **dock**: Persist panel sizes via Group onLayoutChanged
- **git**: Unify git operations and harden path validation
- **git**: Split operations.rs God File by services pattern
- **git**: Split local.rs and parsers.rs per services pattern
- **git**: Split transport, cache and status_worker per services pattern
- **git**: Split git commands and commit service per services pattern
- **app**: Auto-retry ErrorBoundary with degraded placeholder
- **app**: Converge fixed panels and titlebar actions into registry
- **dock**: Extract useZoneExpandCollapse hook
- **ui**: Rename ResizablePanel to OverlayPanel
- **app**: Introduce AppShell window skeleton
- **layout**: Drop Phase-3 sidebar legacy code
- **file**: Unify file reading behind AccessScope-strategy read_file
- **git**: Extract ToolbarControls from DiffToolbar
- **editor,git**: Split oversized components under the 300-line limit
- **typography**: Unify font system SSOT (Phase 0-4)
- **library**: Fold Skills panel into Library view
- **terminal**: Unify poisoned-lock handling
- **status-bar**: Extract static registry for items
- **dap**: Extract headless build service
- **editor**: AST-based runnable discovery
- **runner**: Give the stop location a single home
- **runner**: Read the stop input from a single subscription
- **debug**: Drop the bypasses the identity grammar made unnecessary
- **runner**: Root-aware tab reuse and a shared frame factory
- **dap**: Split DapManager into layered use-case modules
- **editor**: Replace navigate slot with goal state model
- **lsp**: Move per-language knowledge into plugin data
- **lsp**: Drop dead settings snapshot and getter
- **lsp**: Move java-only frontend branches to plugin data
- **lsp**: Fix neeko-check review violations
- **watcher**: Route events through one sink and release watchers on unwatch
- **paths**: Route browser-domain path forms through fileRef
- **paths**: State the absolute-path contract and delegate the url form
- **scripts**: Make lint mean all static checks and test mean one run
- **scripts**: Make test mean all three suites, like lint means all static
- **git**: Isolate blocking path resolution
- **git**: Isolate blocking repo open and validation
- **watcher**: 事件名映射单一源化并补无 GUI 契约测试
- **git**: Single-source read-only git semantics
- **dap**: Spawn build and debuggee scripts via the executor
- **theme**: Sync WSL theme files through the unified executor
- **file**: Migrate file services to argv/script execution
- **connection**: Use argv/script execution for home and dirs
- **fonts**: Move font enumeration into platform adapters
- **naming**: Unify domain terms on Workspace and checkout
- **file**: Address file IO by a WorkspaceSession value object
- **identity**: Model tabs by WorkspaceSession identity
- **app**: Split the composition root into a directory module
- **lint**: Clear clippy --all-targets across the test code
- **test**: Gate platform-specific tests at item level
- **skill**: Split SkillsPanel and share rail pieces
- **shared**: Unify rail rows, tag-group CRUD and delete confirm
- **library**: Split oversized panels and adopt shared rails
- **diff**: Split view utils by invariant
- **git**: Derive the filter vocabulary from the domain type
- **git**: Route git commands via WorkspaceSession object
- **terminal**: Address terminals by workspace session
- **agent-chat**: Extract cache sync and output clipping
- **git**: Route status badges and icons through the git-status palette
- **shared**: Consolidate cross-feature components and confirms
- **git**: Extract the shared branch display rules
- **editor**: Single-source tab foreground/order
- **guards**: Extract a shared external-command primitive
- **editor**: Narrow mouseClickGuard blast radius to unfocused only
- **shared**: Extract useTransientFlag for one-shot UI feedback
- **ui**: Adopt useTransientFlag in existing copy-feedback buttons
- **agent-hooks**: Split the hooks domain by failure strategy
- **hooks**: Migrate agent-hooks ingest to the HTTP gateway engine
- **terminal**: Extract ResizeObserver self-excitation guard
- **terminal**: Add shared xterm options factory
- **task**: Adopt shared terminal helpers
- **file**: Split panel state into focused sub-hooks
- **file**: Give the tree a single addressing surface
- **runner**: Expose the line index as the single construction point
- **db**: Split common/db into a module and add a connection pool
- **db**: Move the migration chain to common/db
- **library**: Back LibraryStore with the shared pool
- **comment**: Move comment translation into a header button
- **agent**: Share one hook for loading an agent's model list
- **settings**: Present the translation agent and model as one control
- **agent**: Move ACP model selection onto the protocol layer
- **agent**: Fold model discovery into one adapter method
- **agent**: Drop the dead Pi table parser
- **agent**: Split serve.rs into a module directory
- **agent**: Rename the serve adapter directory to opencode
- **agent**: Replace ChatStart enum with ChatLaunch argv struct
- **agent**: Read agent config from agentStore everywhere
- **agent**: Drop the two frontend config copies
- **commit**: Drop the redundant agent command override
- **dsh-neeko**: Split TuiApp into owned subsystems and fix the interaction glue
- **dsh-neeko**: Split row rendering out of the event merge
- **dsh-neeko**: Extract the /resume state machine out of TuiApp
- **dsh-neeko**: Move the notice log and the row cache out of TuiApp
- **dsh-neeko**: Give the dock one occupant instead of three sets of flags
- **watcher**: Expose pure seams for event-driven tests
- **settings**: Translate notification event labels to English
- **notification**: Translate notification copy to English
- **notification**: Make agent alerts system-notification only
- **watcher**: Give git-meta path matching a single source
- **watcher**: Make the merge decision a pure function
- **project**: Drop unused isLast data chain from project grouping
- **styles**: Split themes into files and extract the variable contract
- **ui**: Turn the custom radio into a Radio primitive
- **guards**: Drop the local ESLint rule, move the criterion into the guard

### 📚 Documentation

- Add best-practices docs and update neeko-check review spec
- Add AI review prototypes and agent session research
- **diff**: Add line-number layout prototype
- Add git domain spec
- **git**: Document stash operations and error classification
- **trellis**: Triage complexity, confirm docs before code
- **backend**: Codify single-platform adapter rule in spec
- **spec**: Require const fn for platform default stubs
- **task**: Record dock layout and fixed panel follow-ups
- **layout**: Sync specs, task PRD and architecture diagram
- **task**: Record drag-pin task scope extensions in PRD
- **task**: Close out drag-tab-to-pin checklist and notes
- **task**: Record lsp navigation ux task with root causes and scope
- **task**: Close out lsp navigation ux notes
- **task**: Close out file-reader-unification notes
- **spec**: Add status-bar development guidelines
- **spec**: Add tab-close and unlisten race conventions
- **trellis**: Editor test-run-buttons design and research
- **trellis**: Runnable detection design
- **spec**: Derivation-rule duplication drift
- **trellis**: Record AST discovery design and probes
- **trellis**: Record the java debug source-navigation session
- **trellis**: Record the java debug backends session
- **trellis**: Plan debug stop reveal via generation and derived state
- **trellis**: Record the stop-reveal task, slice 3 plan and two conventions
- **trellis**: Record the out-of-range dedup and composition test
- **tasks**: Add debug bp disable/rerun task docs
- **tasks**: Record source-identity check pass and doc corrections
- **spec**: Capture navigation goal contract and fill follow-up task docs
- **lsp**: Add lsp-domain spec with applyEdit contract and refactor ledger
- **spec**: Add diagnostic code display policy to lsp-domain
- **spec**: Capture watcher lifecycle and read-only git contracts
- **agents**: Split AGENTS.md by code boundary
- **contributing**: Replace rule mirrors with a location index
- **spec**: Record the repository-unit git status contract
- **spec**: Split the mount and retry predicates in the repo-unit contract
- **gate**: Cite the script names instead of spelling out commands
- **gate**: Record why packages/dsh-neeko sits outside the gate
- **spec**: Record the file-level timer boundary and how to extend it
- **spec**: Require a global host for store-driven dialogs
- **review**: Align neeko-check skill with the 15 red lines
- **spec**: Turn the Problems panel's lingering notes into decision records
- **spec**: Define the unified command-execution standard
- **spec**: Define git derived-value freshness and ahead/behind single source
- **guards**: Document the gate declaration and the false-green trap
- **spec**: Define the real-source test determinism contract
- Cite red line ids instead of retired pillars
- **rules**: Scope red line 10 to test-domain platform gates
- **git**: Record WorkspaceSession addressing contract
- **task**: Check off LSP diagnostics ownership acceptance criteria
- **domain-model**: Document terminal address derivation
- **spec**: Define the workspace-scoped run root contract
- **terminal**: Record 10-13 insert arbitration and delivery contracts
- **spec**: Record the notification platform findings
- **trellis**: Record the agent notification task
- **git**: Record the conflict read path contract and its known edge
- **trellis**: Record the conflict diff view task and its Layer 2 split
- **spec**: Sync the specs with the shared-component refactors
- **trellis**: Record git-conflict-resolve Layer 2 sessions and task state
- **trellis**: Record editor-tab-single-source task and session
- **trellis**: Record the guard concurrency and node-environment migration
- **trellis**: Record guard-local-wall-clock task and session
- **trellis**: Steer the dev-loop check to check:quick
- **spec**: Document the lightweight check:quick tier
- **task**: Record the guard wall-clock reductions and review fixes
- **task**: Record the macOS notification identity contract
- **trellis**: Record the conflict-resolve verification session
- **trellis**: Record the opencode-2x verification session
- **trellis**: Record the multi-CLI notify tasks and hooks domain spec
- **spec**: Record the macOS notification identity contract and core-domain layering
- **task**: Backfill 10-12-agent-notify AC/Phase C state and fix dangling pointers
- **hooks**: Repoint task-dir evidence pointers at the agent-hooks spec
- **task**: Backfill 10-16-notify AC state and archive-proof the hooks spec
- **spec**: Record the HTTP gateway topology and its test pitfalls
- **spec**: Record the two terminal resize dedup invariants
- **spec**: Record the file tree expansion and addressing invariants
- **task**: Record the ACP model selection task
- **spec**: Compare the four agent chat transports side by side
- Make check:quick the default check and keep check at push time
- **tools**: Point the rust test gap at pre-push, not at pnpm check
- **spec**: Record what Pi's second phase actually needed
- **spec**: Record the session-config checklist for new transports
- **spec**: Record the settle semantics and the model catalog contract
- **task**: Backfill the Pi rpc adapter execution checklist
- **spec**: Record the opencode serve dual-stack protocol facts
- **spec**: Record the argv carrier rule and the chat launch contract
- **spec**: Record the agent config single-source contract
- **spec**: Record the chat transport registry and wire format contracts
- **spec**: Document usage telemetry contracts per transport
- **spec**: Document composer palette contracts and commands capability
- **spec**: Document token composer and opencode command discovery
- **spec**: Record the stale-contract false-green lesson and backfill U7
- **spec**: Add the clean-install re-verification rule
- **spec**: Correct the duplicate-type lesson to the nested workspace root
- Record the dsh-neeko TUI lessons in the spec ledger
- **spec**: Record the TUI renderer, fold and repaint lessons
- **dsh-neeko**: Document the TUI rounds and the bridge surface
- **task**: Record the resume round, including the wrong turns
- **task**: Record the pi-parity, layout and review rounds
- **dsh-neeko**: Add the package guide and record the screen-mode round
- **dsh-neeko**: Record the pi alignment round and what it cost to get wrong
- **dsh-neeko**: Carry pi's copyright notice, which MIT requires
- **dsh-neeko**: Make the pi notice name its sources, not just the packages
- **dsh-neeko**: Point npm at the repository, issues, and package directory
- **task**: Record the fsevents exclusion findings
- **spec**: Record the cost of real-source tests
- **spec**: Quote the English notification labels in the transports spec
- **task**: Close the stream-consolidation task by recording what it did not do
- **task**: Close the composer token editor with its manual verification recorded
- **task**: Close three chat tasks, two as done and one as superseded
- **agents**: Stop the dev loop from re-running the checks
- **task**: Decide ctrl+g stays out of the TUI
- **spec**: Document self-supplied hook sources and their two traps
- **task**: Close the DSH notify task with what actually shipped
- **task**: Close the real-CLI verification gap across six agents
- **task**: Pivot the UI audit into UI polish implementation
- **spec**: Add design tokens guide with eight pitfalls
- **spec**: Record the styles layout rules and the dropped ESLint rule
- **spec**: Record the text-accent trap and terminal reuse
- **readme**: Rewrite README as an AI-native workspace story
- **trellis**: Record byte channel and asset preview contracts
- **file**: Point the feature file API at the shared byte channel

### ⚡ Performance

- **git**: Make full_diff_context_lines a const fn
- **terminal**: Load Canvas renderer to curb DOM-renderer memory growth
- **file-watcher**: Implement targeted tree refresh with dual-window debounce
- **file**: Prune ignored directories before descending into them
- **git**: Collapse untracked dirs and cap status payload size
- **agent-chat**: Eliminate deep clone on message cache read/write
- **font**: Accelerate picker and unify typography SSOT
- **test**: Split node/jsdom environments and raise worker concurrency
- **lsp**: Coalesce diagnostics burst and lazy-render Problems rows
- **lsp**: Render Problems groups incrementally and give rows unique keys
- **guards**: Run command gates concurrently in the local stage
- **lint**: Keep eslint and tsc caches valid across mtime changes
- **guards**: Gate the selftest on the framework being touched

### 🧪 Testing

- **diff**: Add renderHook tests for nav and review hooks
- **editor**: Cover the file editor composition layer
- Make CI tests deterministic and platform-hermetic
- Fix dap external-source test path portability
- **watcher**: Make idempotency tests load-independent
- **guards**: Pin repository-unit identity and the write-command closure
- **paths**: Cover openHtmlInBrowserPanel's url and docking side effects
- **gate**: Enforce the frontend coverage floors in CI
- **gate**: Gate Rust line coverage at 60 in CI
- **prompts**: Cover dialog close paths and overlay coupling
- **guards**: Enforce single source for read-only git semantics
- **guards**: Enforce unified command execution
- **guards**: Ban absolute-zero event-observer asserts in the nondeterministic domain
- **dap**: Cover Java plan on a worktree root outside the project
- **watcher**: Avoid FSEvents streams in mount switch test
- **guards**: Enforce single terminal key mint
- **guards**: Enforce the terminal run root and its teardown route
- **agent-hooks**: Pin v2 template contract and freeze v1 template
- **frontend**: Move DOM-free suites to the node vitest environment
- **testing**: Centralize file tree node fixtures
- **file**: Guard the panel wiring and the expand path
- **agent**: Prove model selection end to end through mockAgent
- **agent**: Guard the transport strings across both sides of the wire
- **guards**: Pin agent config single-source with a machine guard
- **guards**: Require chat capability checks to honor chat_enabled
- **dsh-neeko**: Pin the repaint, spinner and submit contracts
- **dsh-neeko**: Share one ANSI stripper across the suite
- **dsh-neeko**: Fail when a spec shadows a module-level helper
- **agent-chat**: Stop spawning the real opencode binary in unit tests
- **watcher**: Drive handler tests with synthetic events
- **notification**: Align delivered-event fixtures with English copy
- **watcher**: Prove the assertions can fail, not just pass
- **styles**: Strip CSS comments before parsing theme files

### ⚙️ Miscellaneous Tasks

- **task**: Archive 08-12-fix-markdown-link-crash-global-error-guard
- **task**: Archive 08-12-cleanup-silent-error-swallowing
- **workspace**: Update tincopper journal
- **workspace**: Record session 132 stash panel work
- **task**: Add git history log scope plan
- **task**: Archive 08-14-git-history-log-scope
- **task**: Archive 08-14-08-15-architecture-debt-cleanup
- **gitignore**: Ignore .dsh directory
- **task**: Archive 08-15-browser-picker-multiselect
- **task**: Archive 08-15-browser-picker-edit-shortcuts
- **task**: Archive 08-15-08-15-worktree-list-empty-path
- Record session journal and archive diff cache task
- **task**: Archive 08-17-browser-as-editor-tab
- Standardize Node.js version to 24
- **task**: Archive 08-25-terminal-memory-governance
- Ignore local .codebuddy directory
- **action-menu**: Clarify new-agent-chat description
- **task**: Archive 08-27-file-tree-git-decoration
- **task**: Archive 08-28-git-large-files
- **task**: Archive 08-28-layout-architecture
- **task**: Archive 08-14-08-15-app-center-routing
- **task**: Archive 08-14-08-15-dock-wrapper-refactor
- **task**: Archive 08-07-drag-tab-to-pin
- **app**: Expose dev-only store debug bridge
- **task**: Archive 08-30-lsp-navigation-ux
- **task**: Archive 08-30-file-reader-unification
- **task**: Archive 08-31-editor-git-component-split
- **task**: Archive 08-31-09-01-typography-font-unify
- **task**: Archive 08-31-font-picker-optimization
- **task**: Archive 09-01-scrollbar-auto-hide
- **trellis**: Archive terminal-webgl-renderer-selfheal (AC1-AC5 verified)
- **task**: Archive 09-03-terminal-drain-long-poll
- **task**: Archive 09-04-terminal-lock-unify
- **task**: Archive 09-04-statusbar-prompts-shortcut
- **task**: Archive 09-04-statusbar-registry
- **task**: Record cmdw-unsaved-confirm task and journal
- **task**: Record editor-test-run-buttons task and journal
- **vitest**: Cap maxWorkers at 2 to fix jsdom worker timeouts
- **task**: Archive 09-06-g6-xy-status-contract
- **trellis**: Record s3/s4 tasks and journal
- **trellis**: Record file tree ignored-state task and journal
- **trellis**: Archive file-tree security task
- **trellis**: Archive cmdw-unsaved-confirm task
- **task**: Archive 09-09-editor-codemirror-singleton
- **ci**: Gate the java debug host with its self-check
- **task**: Archive 09-04-editor-test-run-buttons
- **task**: Archive 09-16-debug-stop-reveal
- **guard**: Make the path-identity scope executable
- **task**: Archive 09-16-debug-bp-disable-rerun
- **task**: Archive 09-16-debug-source-identity
- **task**: Archive 09-17-console-links-tabkey-worktree
- **lsp**: Extend auto-import probe with import-candidate sampling
- **task**: Archive 09-20-problems-perf
- **task**: Log quickfix no-preselect round and refactor ledger
- **task**: Fill lsp task context ledgers
- **task**: Record R5 language-branch scan result
- **task**: Mark AC3 verified and record java branch removal
- **task**: Log round 12 diagnostic code display policy
- **task**: Mark AC4 verified and AC6 gated, add AC5 rust checklist
- **task**: Archive lsp-auto-import-diagnostics (AC5 verified, gates green)
- **task**: Archive 09-12-java-debug-backends (JDTLS/host dual backend, WSL marked known-limit)
- **task**: Archive 09-21-ctrl-hover-references
- **task**: Archive 09-24-editor-change-highlight
- **task**: Archive 09-24-git-unversioned-expansion-cache
- Ignore .qoder directory
- **task**: Archive 09-24-watcher-lifecycle-and-git-lock
- **agents**: Guard AGENTS.md size and red-line routing
- **guard**: Fix AGENTS.md size budget and enforce red-line ledger
- **task**: Record the 09-26-worktree-repo-identity task
- **tools**: Add the worktree manual hand-test script
- **gate**: Split the static gate from the test gate across commit and push
- **scripts**: Name each gate once and give lint a write-back entry
- **gate**: Call every gate by script name and widen what triggers it
- **guards**: Pin the script references that hooks, CI and docs cite
- **docs**: Delete the stale state-management copy at the repo root
- **gate**: Gate the production bundle and name the host build
- **task**: Record the 10-01-library-prompt-dialog-host task
- **task**: Record the 10-01-path-identity-alphabet task
- **task**: Record the 10-01-async-path-resolution task
- **guards**: Forbid blocking fs primitives outside the pool
- **task**: Record the 10-02-blocking-fs-sweep task
- **task**: Archive 10-01-library-prompt-dialog-host
- **task**: Record 10-04 git-sync-cancel-console
- **task**: Archive 10-04-git-sync-cancel-console
- **task**: Archive 10-02-blocking-fs-sweep
- **task**: Archive 10-01-async-path-resolution
- **task**: Archive 10-01-path-identity-alphabet
- **task**: Record 10-05 wsl-ssh-remote-changes-parity
- **task**: Archive 09-26-worktree-repo-identity
- **task**: Record 10-05 app-exit-git-child-cleanup
- **task**: Archive 10-05-app-exit-git-child-cleanup
- **task**: Expand 10-05 to cover WSL/SSH exit-kill parity
- **task**: Drop 10-05 wsl-ssh-remote-changes-parity
- **task**: Archive invariant-enforcement work and record journal
- **toolchain**: Pin the Rust toolchain version
- **guards**: Register the two Problems-rendering invariants
- **workspace**: Record session 256 and backfill the commit hashes
- **task**: Record the unify-command-execution artifacts
- **ci**: Clarify what the release build workflow covers
- **task**: Add git-status-realtime planning artifacts
- **task**: Archive 10-07-git-status-realtime
- **task**: Add gate-orchestration planning artifacts
- **task**: Archive 10-08-gate-orchestration
- Fill gate-orchestration session details
- **task**: Add real-source-test-determinism planning artifacts
- **task**: Archive 10-08-real-source-test-determinism
- **task**: Add file IO workspace scope and git command session plans
- **task**: Archive 10-09-file-io-workspace-scope
- **task**: Archive 10-08-worktree-run-debug
- **task**: Archive 10-09-watcher-boundary-cost-model
- **task**: Archive 10-10-tab-identity-workspace-session
- **toolchain**: Install rust-analyzer with the pinned toolchain
- **guards**: Gate the all-target Rust lint at local/push/CI and drop the duplicate
- **trellis**: Record the L2 ban task and journals
- Keep check and evidence jobs independent, pinned by guard rule A4
- **trellis**: Record the ticket, pending, and governance sessions
- **library**: Remove the dead MCP tag-group dialog
- **task**: Archive 10-07-unify-command-execution
- **task**: Archive 10-08-workspace-naming
- **task**: Archive 10-09-git-command-workspace-session
- **task**: Archive 10-10-lsp-failure-diagnostics-ownership
- **task**: Archive 10-11-test-platform-cfg-item-scope
- **task**: Record 10-12 terminal addressing migration
- **task**: Record run root addressing plan
- **task**: Archive 10-12-terminal-run-root-workspace-scope
- **pi**: Switch to scoped pi-subagents and add pi-timing
- **guards**: Widen the workspace-session addressing guard
- **task**: Archive 10-12-terminal-insert-workspace-scope
- **task**: Archive 10-13-agent-insert-addressing-arbitration
- **task**: Archive 10-14-git-conflict-diff-view
- **trellis**: Update to v0.6.17
- **task**: Archive 10-14-git-conflict-resolve
- **task**: Archive 10-14-opencode-2x-support
- **task**: Archive 10-15-editor-tab-single-source
- **task**: Archive 10-16-guard-local-wall-clock
- **guards**: Fix frontend test selection and shrink size baselines
- **task**: Archive 10-12-agent-notify
- **task**: Archive 10-16-notify-claude-compat
- **task**: Archive 10-16-notify-codex
- **task**: Record cs-http-gateway planning and implementation artifacts
- **task**: Archive 10-17-cs-http-gateway
- **task**: Archive 10-19-code-comment-translation
- **guards**: Raise the lint_fe budget to match its cold-cache cost
- **task**: Archive 10-19-generic-sqlite-cache
- **task**: Archive 10-20-unify-acp-model-selection
- **task**: Record the capability-unify and two planned tasks
- **task**: Record the four-state availability decision
- **task**: Archive 10-21-pi-rpc-adapter
- **task**: Archive 10-20-opencode-2x-serve-dual-stack
- **task**: Record the chat launch unify task artifacts
- **task**: Archive 10-23-chat-launch-unify
- **trellis**: Add 10-23-agent-chat-registry task artifacts
- **trellis**: Add 10-24-agent-chat-context-usage artifacts
- **task**: Archive 10-24-agent-chat-context-usage
- **task**: Record mention-slash-palette design addenda
- **task**: Archive 10-17-dsh-neeko-bridge-fix
- Give the workspace root the same repository pointers
- Merge the dsh-neeko TUI package into main
- Reuse the lint caches and record the check:quick cost model
- **skills**: Record the BeautifulRust skill pair in the project lock
- **task**: Archive 10-25-watcher-test-decoupling
- **task**: Archive 10-25-fsevent-stream-consolidation
- **task**: Archive 10-24-composer-token-editor
- **task**: Archive 10-23-agent-config-single-source
- **task**: Archive 10-23-agent-chat-registry
- **task**: Archive 10-21-mention-slash-palette
- **task**: Archive 10-18-dsh-tui
- **task**: Archive 10-16-notify-dsh
- **task**: Archive 10-16-agent-notify-more-clis
- **task**: Archive 08-17-web-agent-page-design
- **task**: Archive 08-24-agent-config-unify
- **task**: Archive 07-26-ui-design-audit
- **task**: Archive 07-26-unified-task-hub
- **guards**: Record component size baseline for three dialog files
- **capabilities**: Grant notification permission query commands
- **task**: Archive 10-28-readme-rework
- Point journal entries at the reworded commit hashes
- Release v1.0.9

### ◀️ Revert

- **task**: Un-archive the two planning-only tasks

### build

- **deps**: Add notification plugin and pin the Tauri toolchain
- **dsh-neeko**: Ship the whole lib dir and disable chunk splitting

## [1.0.6] - 2026-08-11

### 🚀 Features

- **git**: Spin refresh button while git info reloads
- **app**: Add crash recovery, terminal leak fix and log rotation

### 🐛 Bug Fixes

- Resolve cross-platform compilation issues
- Gate platform-specific imports behind cfg to fix unused warnings
- Resolve Linux clippy warnings and unused Result error
- **clippy**: Resolve lint errors failing Windows CI
- **windows**: Make cargo test pass on Windows CI
- **tauri**: Embed Common-Controls v6 manifest for test binaries
- **git**: Invalidate diff cache on git panel refresh
- **git**: Preserve ignored files state after Git panel refresh

### 🚜 Refactor

- **platform**: Centralize platform-difference logic
- **git**: Consolidate exec-target triple enum into single ExecTarget
- **exec**: Remove deprecated command helpers and clean platform code

### 🎨 Styling

- Place module doc comments before cfg attributes

### 🧪 Testing

- Fix 8 Windows-only test failures

### ⚙️ Miscellaneous Tasks

- **ci**: Optimize CI/CD pipeline for faster feedback
- **task**: Archive 08-10-platform-diff-centralization
- **task**: Archive 08-11-exec-target-consolidation
- Release v1.0.6

## [1.0.5] - 2026-08-10

### 🚀 Features

- Complete Neeko MVP with terminal, diff, git management and agent integration
- Add custom app icon with blue-purple gradient N on dark background
- Add shell selector in settings panel
- Redesign settings as full dialog with left-nav + right-content layout
- Add font family selector in settings with system font discovery
- Set Cascadia Code as default terminal font on Linux
- Add SideTerminalView with Ctrl+Alt+T / Ctrl+W shortcuts
- Add OpenIDE, toast notifications, draggable side terminal divider, and UI polish
- Add side terminal button to project header, fix always-visible buttons
- Improve terminal resize handling and add file logging
- Add EULA, publisher info, and hide console window on Windows
- Enhance DiffView with syntax highlighting, block navigation, and fast git2 diff
- Auto-refresh sidebar when project files change
- Worktree terminals, inline rename, file watch, diff improvements + cleanup
- 项目折叠状态持久化 - 记住每个项目的折叠状态
- Add WSL terminal support (Phase 1)
- Add SSH remote terminal support (Phase 2)
- Add dropdown menu for WSL and SSH options
- Improve WSL dialog with path selector and auto project name
- Improve WSL terminal support with UTF-8 encoding fix and path autocomplete
- Add SSH re-auth dialog, fix terminal resize, refactor App.tsx
- Add real agent icons (SVG/PNG) and AgentIcon component
- Replace emojis with SVG icons for WSL/SSH, add distro-specific logos, and revamp project avatars
- Gate WSL support to Windows only (frontend + backend)
- Persist sidebar and side terminal widths in sessions.json
- Custom Agent CLI support with Settings panel and command override
- Add Ctrl+R terminal refresh with proper PTY cleanup
- WSL/SSH git feature parity, IDE selection, and consistency
- WSL/SSH worktree cycling, SSH credential persistence, file tree hierarchy, UI fixes
- IDE icons from assets, default fallback, command-based icon matching
- 改进SSH打开IDE功能，支持跨平台和Cursor IDE
- Add per-project settings dialog and context menu for agent/IDE selection
- Replace branch list with searchable dropdown in project header
- Support multiple side terminal windows with tile layout
- Add drag-and-drop reordering for local projects
- Add Claude AI assistant integration files
- Add check_agents_installed Tauri command
- Add blockCtrlC prop to prevent Ctrl+C killing Agent in TerminalView
- **agent**: Show CLI installation status in dropdown with toast feedback
- Rebuild blank terminal when selecting None agent + pass showToast to TitleBar
- Smart Ctrl+C - copy selected text via Clipboard API while blocking SIGINT
- Add terminalWrapperRefs and switchAgentInTerminal for instant agent switch
- Add wslWrapperRefs and switchAgentInWslTerminal
- Add remoteWrapperRefs and switchAgentInRemoteTerminal
- Export switch-agent functions from terminal barrel
- Use switchAgentInTerminal in handleSelectLocalAgent for instant switch
- Use switchAgentInWslTerminal in handleSelectWslAgent
- Use switchAgentInRemoteTerminal in handleSelectRemoteAgent
- Filter .neeko/ paths from sidebar file tree
- Add quick worktree creation mode and improve worktree deletion flow
- **worktree**: Worktree-diff-preview
- Replace hand-written Add dropdown with shadcn DropdownMenu
- 重构 TitleBar 布局并添加多 Tab 终端支持
- **theme**: Add One Dark Pro and Claude themes
- **files**: Add Files panel with multi-tab editor, syntax highlighting, and markdown preview
- **agent**: Add gear button to manage agent visibility in bar
- **settings**: Split fontSize into appearanceFontSize, editorFontSize, terminalFontSize
- **settings**: Merge font-size-split - split fontSize into Appearance/Editor/Terminal
- **trellis**: Add markdown-preview-enhancement task with technical plan
- **ui**: Add MarkdownPreview component with GFM and diagram support
- **sidebar**: Restructure project sidebar to grouped display with local/worktree sections
- **codemirror**: Extend language support with common file types
- **skill**: Add skill data model and tool adapter foundation
- **terminal**: Add split pane layout with PTY resize fix
- **skill**: Add installer, scanner, and content hash modules
- **skill**: Add tag system commands and auto-create Default group
- **skill**: Add sync engine for deploying skills to agent tools
- **skill**: Add SkillsPanel frontend UI with component architecture
- **skill**: Add project-tag-group binding with migration v2
- **skill**: Refactor SkillsPanel to three-column navigation layout
- **skill**: Add create skill command and dialog
- **skill**: Replace description input with CodeMirror markdown editor for create skill
- **editor**: Add custom CodeMirror syntax highlighting that follows app theme
- **agents**: Add Skill Path configuration UI
- **skills**: Add resizable panel for skill dialogs
- **skills**: Implement marketplace backend for Skills.sh integration
- Add Ctrl+W shortcut to close active terminal tab
- **skills**: Implement marketplace UI with leaderboard and search
- **connections**: Add worktree support and fix branch switching for WSL/SSH projects
- **skill**: Redesign marketplace card with avatar and grid layout
- **skill**: Add source filtering and pagination to marketplace
- **skill**: Remove tool status feature and related UI components
- Replace auto-start agent with project guide page
- **settings**: Convert settings panel from modal to full-page view
- **opencode**: Sync Neeko theme to OpenCode configuration
- **ssh**: Add Enter Credentials button and improve auth error handling
- **worktree**: Change default worktree path to home directory
- **theme**: Sync application theme to OpenCode TUI config for WSL projects
- **git**: Add full git operations panel and bug fixes
- **project-list**: Add drag-and-drop sorting with cursor following for local, WSL, and SSH projects
- **shortcuts**: Add customizable keyboard shortcuts with settings panel UI
- **git**: Open diff tab on file click in commit panel with dedup
- **tabs**: Show agent icon in terminal tab when bound to an agent
- **dock**: Replace fixed layout with IntelliJ-style docking framework
- **ui**: Adopt IDEA 2026 Islands floating panel design with gradient background
- **settings**: Open settings as a tab instead of replacing center content
- **guide**: Add Settings button to project guide page
- **git**: Add git log viewer with commit detail panel and graph visualization
- **files**: Add HTML file preview with iframe sandbox
- **git-panel**: Add stage buttons for unversioned files
- **git**: Add AI-powered commit message generation via agent CLI
- **panel**: Add unified Active Project Context for WSL/SSH panel support
- **commit**: Pass agentId and agentCommandOverride to generateCommitMessage
- **ai-commit**: Support WSL and SSH remote AI commit message generation
- **shortcut**: Add Alt+Arrow and Ctrl+Tab for tab cycling
- Support native macOS title bar with overlay style and custom icon placement
- Fix cross-platform title bar issues and optimize macOS overlay placement
- **editor**: Add left/right editor group split for tabs
- **agent**: Add default pi CLI agent and fix settings theme switching
- **theme**: Add Pi CLI agent theme sync support alongside OpenCode themes
- **task-runner**: Add task runner with terminal integration and project avatar
- **titlebar**: Add branch switcher to title bar with shared dropdown component
- **task**: Support task tab reuse with exit code propagation and clean terminal rebuild
- **terminal**: Add Ctrl+Enter and Alt+Enter newline support
- 支持鼠标中键关闭 tab，启用 macOSPrivateApi
- **ui**: Replace hardcoded Chinese strings with English
- **terminal**: Add WebGL accelerated rendering
- Make WebGL terminal renderer a user config option
- 添加 Nerd Font Symbols fallback 支持终端图标渲染
- Optimize exit cleanup - background parallel shutdown for terminal/remote/watcher
- Add expand chevron arrow indicator to Files panel directories
- Make Pi/OpenCode theme sync configurable with user toggles
- **browser**: Add embedded browser panel with terminal link support
- **browser**: Support file:// URLs and improve layout
- **browser**: Add element picker with prompt submission and auto-refresh
- Return GitInfo from refresh_git_info and sync to frontend store
- Elevate Settings from tab to app-level view with appViewStore
- **settings**: Add Project panel and source built-in agents from backend
- **panel**: Redesign projects panel as V1 Reference Faithful
- **project**: Customizable avatar color per project
- **browser**: Add open-in-browser for html files in files panel
- **dock**: Animate right zone resize on panel switch
- **watcher**: Emit file-changed event with debounce for tab refresh
- **editor**: Add pinned tab panel with resizable layout
- **dock**: Persist left panel width across sessions
- **ide**: Split IDE dropdown into "set default" (row) and "open now" (▶)
- **files**: Auto-reload HTML preview and browser on file change
- **watcher**: Emit file-tree-changed event on create/remove
- **files**: Color file names by git status
- **files**: Color file names by git status in Files panel
- **ui**: Add file icons to changes list
- **ui**: Support per-project task state tracking
- **tooling**: Phase 1 — ESLint + Clippy quality gates
- **core**: Phase 2 backend layering — core module, services extraction, empty stubs cleanup
- **skill**: Fill repository.rs with real SQL, SkillStore delegates to SkillRepository
- **frontend**: Phase 3 frontend layering — per-feature api/ wrappers + import isolation
- Phase 4 — eliminate 55 unwrap() calls in production code
- Spec compliance — editor to app/, invoke isolation, ESLint no-restricted-imports error
- **core**: Phase A — extract cross-domain logic to core/services/commit and core/watcher
- **core**: Phase B — core/db.rs, naming conventions, module visibility
- Phase C — ESLint rules to error, lib.rs deny sync, spec alignment
- Custom theme support via ~/.neeko/themes/*.json
- **theme**: Refresh dark theme palette to Apple-inspired colors
- **styles**: Introduce Apple design tokens + refresh shadcn variables
- **theme**: Adjust dark theme base + panel colors to #181A1C / #272A30
- **theme**: Add OKLCH dark theme as new default, rename old dark to classic-dark
- **ui**: 添加 ConfirmDialog 组件并统一删除确认弹窗
- **terminal**: Add scroll-to-bottom floating button
- **editor**: Support code selection and AI agent interaction in editor and diff
- **lsp**: Auto-position cursor on cross-file go-to-definition
- **lsp**: Phase 1 — LSP engine, StatusBar, diagnostics integration
- **editor**: Add drag-and-drop tab reordering
- **file**: Add drag-and-drop file path to active terminal tab
- **conversation**: Add backend core — Adapter trait, Manager, Tauri commands
- **conversation**: Implement 7 agent session adapters
- **conversation**: Add frontend UI — Panel, List, Viewer, Resume
- **conversation**: Add OpenCode resume support via --session flag
- **conversation**: Add Pi resume support via --session flag
- **conversation**: Render messages as Markdown with syntax highlighting + chat bubble style
- **conversation**: Redesign viewer as chat-style with bubbles, auto-scroll, max-width layout
- **conversation**: Normalize titles with orca-aligned pipeline
- **conversation**: View page UX optimization
- **conversation**: Strip tool calls from preview, move buttons to first row
- **conversation**: Compact list item layout, strip think tags
- **markdown**: Add diff block rendering via InlineDiffBlock
- **lsp**: Stability fixes, session lifecycle, and hover tooltip improvements
- **terminal**: File path click to open in editor tab
- **pr**: Load all repo labels and authors for filter dropdowns
- **pr**: Add search input in author/label filter dropdowns
- **pr**: Show assignee in PR list
- **pr**: Add assignee filter dropdown
- **pr**: Show user avatars in PR list and detail page
- **pr**: Use GitHub avatar images instead of colored initials
- **git**: In-app HTTPS git login via credential subsystem
- **git**: 支持 HTTPS 凭据交互式提交（exec_with_credentials + PushOutcome）
- **git**: 同步 ahead/behind 到全局 store
- Add notification system (StatusBar bell icon + toast + list + detail)
- Bridge showToast to notification system
- **pr**: Redesigned PR detail header and list state badge
- **git**: Detect Git provider from remote URL (GitHub/GitLab/Bitbucket/Gitee)
- **agent**: Add omp/reasonix presets, custom icon upload, installed-only agent bar
- Add LSP error toast notifications, URI parsing fix, TSX/JSX language map support
- Unified CommandExecutor trait (local/WSL/SSH) + LSP PATH resolution fix
- **executor**: Async structured output collection + WSL consolidation
- **lsp**: Project profile, flood control, and faster go-to-definition
- **lsp**: Settings, custom servers, and file_extensions routing
- **lsp**: Project-level primary language override
- **lsp**: InitializationOptions and extension conflict warnings
- **agents**: Add Grok agent icon
- **debug**: Add DAP debug sessions with island-style panel UI
- **keymap**: Make all app shortcuts user-configurable
- **editor**: IDEA-like navigate back/forward and rebind tab keys
- **quick-open**: Goto File, Recent Files, and MRU Ctrl+Tab switcher
- **editor**: File Structure, Find Usages UI, split keys, IDEA preset
- **task**: Auto-discover package.json scripts as runnable tasks
- **task**: Discover Go/Rust/Python/Node main entry points for Run
- **task**: Discover Java main entries for Maven/Gradle/Spring Boot
- **task**: Run tasks in bottom Console panel instead of editor tabs
- **skill**: Close install→tag→project→agent loop (install-only)
- **skill**: Git install, market assign, and update checks
- **skill**: Library source/tag filter, card layout reorg, marketplace API fix, Scan/Meta loading feedback
- **skill**: Source info in ViewSkillDialog, quick View/Edit on card, expand panel
- **skill**: Opencode default path, dynamic agent strip, custom agent scan
- Add project skill import and binding controls
- **skill**: Complete project skill relation management
- **skill**: Add source filter on project and agent skill lists
- **skill**: Fold overflow project agent chips with wrap and icon collapse
- **skill**: Wire library enable and enrich agent skill actions
- **conversation**: Extensible multi-agent history adapters
- **conversation**: Search, agent filter, and themed history icons
- **conversation**: Modernize history list UI
- **conversation**: Fishbone history load with skeleton and faster scan
- **conversation**: Project-scoped paged history with infinite scroll
- **conversation**: Scoped discovery, disk index, and scan progress
- **conversation**: Truncate long conversation tab titles with ellipsis
- **git-log**: Refactor to dock panel with diff singleton, inline expand, and compact graph
- **git-log**: Polish commit list UI with scope, path layout, and graph alignment
- **diff**: Combined multi-file diff view with selectable lines and AI review
- **git**: Merge Commit and Git Log into Git Control panel
- 文件上下文菜单新增「在系统浏览器中打开」HTML 文件选项
- FileViewer 编辑器头部新增「打开系统浏览器」按钮
- **git**: Add discard all changes action with confirmation dialog
- **action-menu**: Unified action menu with dropdown, palette, and untitled save-as flow
- **dock**: Add reorderPanelsInZone action
- **git**: Support remote branch checkout and display in branch dropdown
- **ui**: Redesign branch switcher dropdown with Hallmark audit fixes
- **skill**: Redesign AssignTagGroupDialog with inline tag group creation
- **skill**: Multi-select tag groups in AssignTagGroupDialog
- **skill**: Confirm before deleting tag with bound skills
- **statusbar**: Show worktree branch and disable branch switching
- **statusbar**: Redesign LSP status menu with nested submenu and server info
- **library**: Add Resource Library with Prompts CRUD and Action integration
- **library**: Add Action templates, import/export, variable fill, dynamic palette
- **agent**: Add Agent Plugin system as unified provider abstraction
- **library**: Add MCP server and Commands resource management
- **agent**: Add Agent Configuration Schema system
- **git**: Add curve sampling helpers and text-column separation spec
- **file**: File management and git status display
- **editor**: Collapsible agent bar with adaptive wrap
- **library**: Library as center tab view + master-detail v7 layout
- **mcp**: Implement MCP marketplace with registry search and install
- **library**: 合并 wip-before-lsp-merge 的 tags/agents/projects 功能
- **library**: Add MCP group view switcher with tags/agents/projects
- **lsp**: Unify completion-detail rendering + flip-to-left positioning
- **lsp**: Wire signature help with themed styling + keymap
- **task**: Add stopping state with per-row status icons in dropdown
- **lsp**: 重构 CodeMirror 补全 UI 为双栏 master-detail 布局
- **browser**: Isolate browser webview per project and restore/hide panel on project switch
- **browser**: Harden url validation and picker channel, extract event constants
- **browser**: Add history stack, title/favicon, useTauriEvent hook, and webview reclaim
- **editor**: Support multi-pin tabs via cross-panel drag
- **app**: Forward macOS Edit menu commands with no-callout paste
- **menu**: Add config-gated DevTools menu item
- **console**: Theme xterm scrollbar to match app chrome
- **file**: Locate active file in tree
- **browser**: Add project-scoped file:// allowlist to open_in_default_browser
- **search**: Add find-in-files content search panel

### 🐛 Bug Fixes

- Add missing icon.icns and fix tauri.conf.json schema URL
- Improve terminal reliability and UI dropdown layering
- Resolve Linux PTY and IME compatibility issues
- Add -ExecutionPolicy Bypass to PowerShell on Windows to allow script execution
- Auto-apply -ExecutionPolicy Bypass for PowerShell regardless of how it is configured
- Detect shell exit and auto-restart terminal session
- Graceful process cleanup to prevent subprocess memory leaks
- Resolve Linux Chinese IME duplicate input issue
- Font selector now closes after selection with proper dropdown UI
- SideTerminalView passes real project.id to backend instead of cache key
- Resolve build errors (TS unused vars, CSS brace imbalance, tsconfig references)
- Use async pick_folder to fix Add Project dialog on macOS
- Reorder pnpm setup before node setup in CI workflow
- Remove pnpm version override to avoid conflict with packageManager
- Add contents write permission for release creation
- MacOS dialog not opening + upgrade tauri to stable
- Update pnpm-lock.yaml for stable tauri deps
- 修复编译错误 - 所有权和可变借用问题
- 删除项目时持久化会话 + 项目默认折叠 + 消除dead_code警告
- Enable log file creation with create(true) flag
- Resolve terminal backspace deletion and build errors
- Show new files in DiffView by reading file content when diff is empty
- Use JavaScript API for directory dialog to fix macOS compatibility
- Add ad-hoc signing for macOS and update release notes with installation instructions
- Disable hardenedRuntime to fix macOS unexpected exit issue
- Suppress terminal resize during sidebar/side-terminal drag to eliminate flicker
- Restore sidebar width from session on app startup
- Eliminate terminal flash on Settings panel interaction
- Eliminate WSL/SSH terminal flash on project selection
- Project collapse only on icon click, fix FileTree double-click
- WSL/SSH button consistency, IDE button visibility, CREATE_NO_WINDOW for git/wsl
- Indent WSL/SSH sub-projects under group header
- IDE button only visible on hover when project is active
- Add indentation for file tree child items under branches
- Support custom IDE paths for SSH remote opening
- Use --folder-uri for VSCode SSH remote opening
- Support macOS DMG bundling with custom layout
- Use platform-specific bundle targets for cross-platform builds
- Resolve macOS terminal character duplication on IME input
- Hide window controls on macOS to preserve native traffic light buttons
- Improve error messages and log silent failures
- Resolve TypeScript errors in P2 hook test fixtures
- Resolve CI compilation and JSON syntax errors
- **terminal**: Sync IME textarea position to cursor
- Resolve compilation errors and clean up WSL module cfg guards
- Resolve Rust compilation errors
- Show IDE icon image in add project dialog instead of filename text
- Restore shell line editing and migrate test to __tests__
- Add env default value in createAgent factory
- Restore PTY native echo for Linux terminal input display
- Clear stale worktree path when switching projects
- Allow Ctrl+C when terminal has text selected to preserve copy behavior
- Track selection state via onSelectionChange for reliable Ctrl+C copy handling
- Delay terminal rebuild on None selection to ensure selected_agent=null is applied
- Update selected_agent state when selecting agent, not just for None
- Recover terminal on switchAgentInTerminal failure
- Improve agent installation detection by using sh -c which and async detection at startup
- **worktree**: Close diff view when switching terminals
- **terminal**: Add min-width to terminal-wrapper for proper flex resize
- Add ResizeObserver to WorktreeTerminalView so main terminal resizes when side terminal is dragged
- Replace HTML5 Drag API with Pointer Events for cross-platform drag sorting
- Reduce startup white screen and fix terminal layout corruption on side panel resize
- Resolve merge conflicts and platform compilation errors
- Resolve user PATH from login shell for agent detection on macOS/Linux
- Restore configured agent on project open, prevent agent re-fire on tab switch, fill terminal width
- **ui**: Fix gear icon, dropdown clipping, and flatten bar button styles
- **appearance**: Apply --font-size CSS var to sidebar project names, file tree, and file tabs
- **skill**: Register 24 skill commands and fix state injection
- **skill**: Use getCmFontStyle for MarkdownEditor theming
- **terminal**: Use paneId in cacheKey for split panes to create独立 PTY 会话
- Use theme border-color for split pane active border
- **agent**: Add Windows support for command existence check
- **skills**: Resolve scan button no response issue
- WSL/SSH terminal tab switching and auto-start agent logic
- **skill**: Adapt marketplace parser to skills.sh RSC format
- **terminal**: Allow closing the last terminal tab
- **terminal**: Let xterm own IME composition lifecycle
- **terminal**: Fix invisible text in light theme and sync terminal theme on switch
- **terminal**: Prevent agent auto-relaunch on tab close and new tab creation
- **terminal**: Unify terminal background and fix layout overflow
- **terminal**: Handle IME shift symbol input
- **terminal**: Close PTY session in background to prevent IPC hanging
- **file-tree**: Remove .trellis from excluded dirs to show it in file tree panel
- **remote**: Restore SSH auth from saved credentials on app restart
- **terminal**: Add terminal-wrapper class to SSH/WSL/Worktree views
- **worktree**: Unify worktree terminal with TerminalView and fix related issues
- Show ProjectGuidePage for local projects instead of auto-creating terminal tab
- **deps**: Add missing @lezer/highlight dependency
- **terminal**: Set overviewRuler width to 0 to disable scrollbar ruler
- **dock**: Default only Projects panel selected, right panels require manual activation
- **dock**: Rework panel toggle behavior and improve guide page visuals
- **ui**: Hide agent bar on non-terminal tabs, remove diff back button
- **theme**: Improve Islands contrast and align panel backgrounds
- Theme real-time update, Files panel load, OpenCode colors, git actions hover
- **ui**: Double default height of commit message textarea
- **ui**: Add padding to diff view content area
- **ui**: Only highlight git log button when tab is open in active project
- **ui**: Align font sizes, file icons, and button styles across panels
- **ui**: Reduce file status badge size, remove border, fix ahead/behind swap
- **ui**: Make toast message width adaptive to content length
- **files**: Use invoke to read HTML file content instead of fetch
- **files**: Prevent iframe stealing focus so Ctrl+W works on preview tab
- **worktree**: Create terminal tab on worktree branch click
- **worktree**: Give worktrees independent tab space like project switching
- **git**: Sync commit panel branch display with worktree selection
- **sidebar**: Highlight active worktree and deselect local on switch
- **files**: Show worktree directory in files panel when worktree active
- **files**: Show project path in panel and fix local/worktree file tree reload
- **file-view**: Use composite tab key and worktree root path for file operations
- **settings**: Allow opening settings tab before project is selected
- **html-preview**: Remove overlay blocking mouse interaction with iframe
- **html-preview**: Enable asset protocol to fix connection refused error
- **html-preview**: Switch from blob URL to srcdoc and inject anchor navigation interceptor to fix sidebar link clicks showing blank page
- **diff**: Show content for untracked and added files
- **panel**: Eliminate flickering and fix WSL/SSH file operations
- **diff**: Open WSL/SSH diff tab correctly from Commit Panel
- **theme**: Write OpenCode theme files to WSL and SSH environments
- **gitlog**: Enable commit diff view for WSL and SSH projects in Git Log
- **theme**: Sync OpenCode theme across local/WSL/SSH on theme change
- **files**: Support lazy loading for deep directories in file panel
- **git**: Refresh ahead/behind after commit and use brightness for button hover states
- **session-bootstrap**: Sync git info to store after refresh on startup
- **editor**: Fix white screen crash from Rules of Hooks violation in EditorGroupLayout
- **editor**: Fix split panel content sync, duplicate keys and terminal resize
- **terminal**: Fix task tab status dot and status update bugs
- Resolve rust fmt and settings panel test failures
- **markdown**: Resolve local image paths via asset protocol
- Avoid app reload when opening terminal in dev
- Remove misleading Clone impl, fix close_all_sessions deadlock, remove dead code
- **opener**: Extract build_reveal_command to prevent opening explorer in tests
- **terminal**: Eliminate garbled output caused by duplicate resize events
- Prevent duplicate IME input on Linux by aligning event loop timing with xterm.js
- **watcher**: Fix throttle drain logic and replace eprintln with log::warn
- **opener**: Merge /select, arg and fix copy path logic
- **agent**: Use $SHELL not bash for interactive PATH lookup
- **ide**: MacOS open -a fallback when IDE shell shim is absent
- **watcher**: Add heartbeat, fallback for --no-optional-locks
- **editor**: Handle pin-only layout and empty left group collapse
- **dock**: Remove right panel resize animation to fix drag lag
- **terminal**: Only destroy task cache on explicit rebuild key bump
- Use local::exec for IDE process spawning
- **ide**: Pass CFBundleName to macOS LaunchServices fallback
- **browser**: Cross-platform picker notify base URL
- Add timeouts and cleanup guards for IPC and drag state
- **terminal**: Kill full process tree on Windows and Unix
- **dock**: Use collapsible panels instead of key-based remount
- **dock**: Clamp right panel size to minSize floor
- **worktree**: Clear worktree state on deactivate
- **file-viewer**: Preserve scroll and cursor when switching tabs
- Eliminate flash-black on skill panel switch by always-mounting content with CSS visibility toggle
- Align 3 IPC command names between frontend invoke and Rust commands
- Add h-full to main content container for full height layout
- **git**: Skip symlinks/junctions and handle typechange status
- 修改配色
- Replace unwrap() panics with Result, return errors from void commands
- Replace hardcoded Local transport in GitCommitPanel, use capabilities in FileViewer
- Startup crash — defer getCurrentWindow to effect, remove context dep from useUnifiedProjectList
- Agent list not refreshing and tab name showing custom: prefix
- **tests**: Update broken imports after stub cleanup
- Resolve import errors from types relocation
- Install missing transitive deps (picomatch, @rolldown/pluginutils, d3)
- Resolve d3 dependency version conflict via pnpm overrides
- _lruCache is not a constructor — corrupted pnpm symlink
- **layout**: Align center editor panel with dock zones (rounded corners + height)
- **ui**: Add overflow-hidden to rounded containers to clip inner content
- **watcher**: Offload watch() to spawn_blocking to avoid IPC freeze
- **theme**: Extract isDarkTheme as single source of truth, fix Mermaid and terminal dark/light checks
- **project**: Add activationConstraint to dnd-kit sensors to restore click events
- **test**: Update type imports to use common:: paths after refactor
- **editor**: Toolbar position below selection, add close button, fix accent color
- Normalize LocationLink responses and fix snake_case IPC params
- Use camelCase for Tauri 2 invoke parameter keys
- **lsp**: Reduce latency, fix cursor position with StrictMode, center scroll
- **git**: Fall back to project path when worktree_path is empty
- **macOS**: Cmd+W closes current tab instead of quitting the app
- **editor**: Tab cursor style — remove grab cursor, add pointer on title span
- **macOS**: Replace prevent_close infinite loop with menu API + window.destroy
- **editor**: Add missing 'conversation' case in getTabIcon to fix TS build error
- **conversation**: Wire all_adapters() into ConversationManager at startup
- **conversation**: Wire adapters at startup + fix glob pattern and project_path matching
- **conversation**: Fix Claude Code adapter for real file format + glob matching
- **conversation**: Clean conversation titles + move time to bottom of item
- **conversation**: Add serde camelCase rename to fix JS field mismatch + defensive agent check
- **conversation**: Rewrite resume flow — create new terminal tab instead of sending to existing
- **conversation**: Enable Claude Code native resume via --resume flag
- **conversation**: Don't drop first resume arg — join all resumeCmd args
- **conversation**: Use taskCommand to launch resume agent directly in PTY, not via shell typing
- **conversation**: Auto-refresh conversation list 2s after resume to reflect updated timestamps
- **conversation**: Sort by updated_at instead of started_at for resumed sessions
- **conversation**: Display updated_at instead of started_at in conversation item time
- **conversation**: Capture thinking and tool_use blocks in Claude Code message parser
- **conversation**: Use char-safe truncate for tool_use preview to avoid unicode panic
- **conversation**: Replace scroll-to-top flash with always-visible nav button
- **macOS**: Cmd+W closes tab only, never the window
- **conversation**: Rewrite OpenCode adapter with correct schema and multi-session support
- **conversation**: Reuse MarkdownPreview for text blocks
- Resolve clippy cast errors and apply cargo fmt
- **conversation**: Skip rendering empty sub-messages
- **editor**: Sync tab order after drag reorder for keyboard navigation
- **pr**: Add missing rename_all to PRComment and CommentReaction structs
- **pr**: Merge PR reviews into comment list
- **pr**: Show comment count and add loading skeleton
- **pr**: Use camelCase field name for commentCount
- **pr**: Replace blank screen with skeleton while checking gh CLI
- **pr**: Render full page skeleton immediately instead of blank screen
- **macos**: Shift Neeko icon left in fullscreen to reclaim traffic-light space
- **macos**: Red close button now closes app without breaking Cmd+W
- **git**: Uncommitted changes count now shows real +A/-D and auto-updates
- **git**: Get_worktree_changed_files now returns correct additions/deletions
- **git**: Local projects also get correct +A/-D from get_changed_files_from_repo
- **pr**: Improve avatar rendering with larger size and fallback
- **pr**: Show user avatar in timeline events
- **pr**: Resolve PR detail data loading issues
- **git**: Resolve nested tokio Runtime panic and stale closure
- **notification**: Polish icons, colors, dialog behavior, remove test buttons
- **git**: Move hooks before early return to fix conditional hook order
- **editor**: Sync layout group activeTabId with project-level newActiveId on close
- Remove nested button DOM warning + drop unused provider label
- **ssh**: PID framing with suffix preservation + bridge half-close
- **git**: Migrate AI Commit WSL from sync wsl.exe to async tokio process
- **diff**: Remove transport-based fallback in useDiffData, unify to projectId
- **executor**: Complete remaining ACs (AC9, AC12, AC14)
- **executor**: Seal abstraction leaks
- Adjust layout heights, spacing, centering and pass projectId to DiffView
- Re-read file content from disk when opening existing tab
- **settings**: Wire LspPanel into SettingsView
- **lsp**: Persist settings through global config.json reliably
- **lsp**: Avoid tokio spawn outside runtime in project activate
- **settings**: Allow spaces and commas in custom LSP form fields
- **shortcuts**: Ignore global keys in settings and text inputs
- **git**: Show friendly PR list load errors
- **editor**: Show custom agent icons in terminal tabs
- **project**: Hover Ctrl+N hints and sync ahead/behind on git refresh
- **exec**: Resolve PATH and run tools per project environment
- **debug**: Default stopOnEntry off and skip runtime-only stops
- **keymap**: Align tab/nav chords with IDEA on macOS
- **keymap**: Keep app shortcuts working when CodeMirror is focused
- **editor**: Focus caret and flash line after navigation jumps
- **ide**: Resolve preset ids like vscode for toolbar icons
- **debug**: Clean delve bins, simplify status bar, drop start toast
- Resolve all remaining cargo warnings — unused imports, dead code, unused mut, glob re-export
- Migrate pnpm config from package.json to pnpm-workspace.yaml
- Align Console panel empty state with DebugPanel style
- **console**: Unify Debug and Task Console default text colors
- **console**: Unify empty-state and line typography for both consoles
- **ui**: Make Debug and Task Console bottom panels mutually exclusive
- **skill**: Restore scroll chain and reference card styling
- **skill**: Parse and backfill missing skill descriptions
- **skill**: Recover descriptions from SKILL.md and market subtitles
- **skill**: Open skills.sh links via system browser
- **skill**: Use skills.sh JSON API for search instead of HTML scraping
- **skill**: Use resolveAgentIconSrc for custom agent icons in AgentSkillContent
- **skill**: Agent toggle and tag-group unlink now refresh skill card list
- **skill**: Highlight project skill agents from disk link, not selected_agents
- **project**: Portal Git actions menu above row hover overlays
- **terminal**: Recycle PTY caches on editor tab close
- **conversation**: Use --resume=<value> form for reasonix pflag
- **conversation**: Use island secondary background in history viewer
- **ui**: Align sidebar tooltips and theme surfaces
- **ui**: Use themed empty-state icons
- **ui**: Update dock panel icons
- **lint**: Resolve 14 clippy cast errors and split lint script
- Resolve lint warnings and test failures
- Worktree 下 Git 操作（commit/stage/push/pull/fetch/diff）现在使用正确的 worktree 路径
- Worktree 切换后 file-tree-changed 事件读回主项目路径覆盖文件树
- Show notification when context menu copy fails
- Space key swallowed by container div onKeyDown handlers
- **notification**: Add copy failure feedback and selectable message text
- **git-control**: Refresh changes list on worktree branch switch
- **ui**: Restore file type icons in ChangesList
- **ui**: Align checkbox in ChangesList and enforce single diff tab
- **editor**: Isolate close button pointer from dnd-kit drag
- **diff**: Enable syntax highlighting in unified view and enhance diff styles
- **git**: Break infinite refresh loop in GitControlPanel history loading
- **skill**: Remove skill from tag group instead of deleting from library
- **skill**: Refresh tag group skill list after remove/add operations
- **skill**: Clear tag group skills on switch to prevent badge mismatch
- Address code-review findings
- **statusbar**: Use prefix ellipsis for long branch names
- **statusbar**: Clean up LSP server display in status bar
- **lsp**: Prevent hover tooltip horizontal scrollbar from covering text
- **onboarding**: Remove unimplemented import-sessions CTA, add tests
- Remove unused i variable in DiagnosticsPanel
- **lsp**: Clean up clippy warnings - remove unused const, add must_use, simplify match
- Resolve exhaustive-deps warnings in BranchStatusBarWidget
- **lsp,agent,skill**: Resolve all clippy warnings to achieve zero warnings
- **git**: Resolve graph line disconnections in commit history
- **git**: Discard untracked files and remove dead code in local.rs
- **git**: Refresh changed files on branch switch
- **git**: Disable branch switching in changes panel when worktree active
- **git**: Open diff tabs in the worktree tab group
- **git**: Worktree branch display, diff tab isolation, tab key dedup
- **git**: Keep diff tab projectId as real project id in worktrees
- **git**: No-wrap diff lines with synced horizontal scrolling
- **git**: Keep local entry branch name stable when worktree active
- **git**: Watch worktree HEAD changes and centralize event names
- **lsp**: Resolve TS session root from opened document + cross-platform file:// parsing
- **lsp**: Unify completion-detail styling with hover tooltips + drop dead code
- **lsp**: Remove duplicate override key + strengthen signatureHelp tests
- **lsp**: Scan subdir for TS root when no document is open
- **task**: Keep event listeners alive during stop to finalize state
- **terminal**: Emit terminal-closed event when forcibly closing session
- Console project filter, tab closing blank, console link navigation
- **file**: Show full-color file icons on light backgrounds
- **file**: 修复根目录新建输入行缩进不对齐
- **browser**: Reset webview zoom after opening devtools and add reset-zoom control
- **browser**: Show devtools as detached window on linux
- **browser**: Open devtools as detached window on macOS too
- **gitlog**: Fix blank commit list until scroll
- **ime**: Strip abandoned pinyin buffer spaces on WKWebView
- **terminal**: Reap detached trees on PTY close
- **project**: Make projects list scrollable
- **editor**: Keep split group on adjacent tab when closing active tab
- **git**: Prevent stale git status from refresh storms
- **editor**: Keep active tab valid after close
- **editor**: Heal stale layout activeTabId to avoid blank pane
- **file**: Refresh expanded dir caches on file move/delete

### 🚜 Refactor

- Modularize App.tsx into domain hooks and MainContent component
- Reorganize components into functional modules and apply React optimizations
- Unify persistence into single sessions.json with auto-migration
- Extract App.tsx into focused hooks and components
- Replace all inline SVGs with lucide-react icon components
- Split lib.rs into command modules, fix type safety and error handling
- Add UnifiedProject types for adapter pattern
- Add ProjectAdapter interface
- Implement LocalProjectAdapter
- Implement WslProjectAdapter
- Implement RemoteProjectAdapter
- Add useUnifiedProjects hook
- **backend**: Reorganize backend module structure
- **terminal**: Extract shared PTY pipeline functions
- Move AgentConfig to state/agent.rs, add changes stats to sidebar
- Add folder-git-2 icon for New Worktree menu items
- Align WSL/SSH worktree layout with local projects
- Move worktree delete button to left of branch name
- Remove unused FileIcon import
- Extract 4 orchestration hooks from App.tsx
- Use conditional rendering for main terminal instead of display:none
- **worktree**: Extract WorktreeList component from ProjectItem
- Move Tab/Agent bar from TitleBar to MainContent top area
- Simplify title bar, migrate add menu to activity bar, adopt dark black theme
- **agent**: Use which crate for cross-platform command detection
- Slim AppLayout props with domain contexts
- Split settings panel into modular components
- Split remote items into focused components
- Complete god-component split and context decomposition
- Replace cross-domain refs with zustand snapshots
- Eliminate prop drilling in main content
- Split app callbacks into domain hooks
- **frontend**: Migrate project/file state to store and split file actions context
- **frontend**: 收敛文件域边界并拆分共享类型
- 合并 src/context 到 src/contexts 统一目录
- **tauri**: Consolidate command handler registration
- **connections**: Support deferred git info loading for WSL/Remote projects
- **agents**: Remove built-in qwen agent support
- **terminal**: Extract cache/helper to standalone modules for Fast Refresh compatibility
- **command**: Unify command execution functions into command/ module
- Move command module to utils/command for better organization
- **frontend**: Eliminate code duplication, remove dead code, and optimize build
- **terminal**: Merge all cache modules into terminalCache.ts and delete separate modules
- **tab**: Unified tab system
- **settings**: Integrate settings tab into current project's tab system
- **ui**: Add --bg-selected variable, move split buttons to agent bar, fix SettingsPanel text color
- Clean up unused git props, fix worktree display and island panel gap
- **ui**: Add icons to worktree remove dialog buttons
- **commands**: Replace std::process::Command with local::exec utility
- **uri-scheme**: Extract neeko:// protocol handler from app.rs into dedicated module
- **command**: Extract process creation into local::exec_detached
- **skills**: Redesign skill panel component architecture
- Inline remote project into editor layout
- Consolidate SSH auth and theme modules (Phase 1A + 1B)
- **theme**: Unify theme orchestration into service.rs with enum strategy pattern
- **frontend**: Collapse EditorGroupPane props from 30+ to 13 via context/store
- **frontend**: Extract useAppContainer into 3 focused hooks
- **frontend**: Unify WSL/Remote terminal views with strategy pattern
- **frontend**: Collapse EditorGroupPane props 13→6, delete sharedPaneProps
- **store**: Add domain comment separators to appStore.ts
- **backend**: Extract git parsers into dedicated parsers.rs
- **backend**: Add GitTransport enum for unified git execution
- **backend**: Add git/operations.rs with 11 shared shell operations
- **backend**: Expand operations.rs with branching + worktree ops
- **backend**: Add unified git commands via GitTransportKind
- **backend**: Migrate stage_files commands to use operations.rs
- **backend**: Batch-migrate 42 git commands to use operations.rs
- **backend**: Migrate stage_all/unstage_all/discard_all to operations.rs
- **frontend**: Add local terminal strategy + enhance TerminalViewBase
- Reorganize Rust backend by domain modules
- Split appStore monolith into 6 domain stores
- **git**: Unify git commands into GitTransport-based dispatch
- **git**: Dedup AI commit cmd, extract useProjectSelection hook
- Decompose useAppContainer god hook, extract useRefreshGitInfo from DockPanelWrappers
- **terminal**: Unify TerminalView — route local through TerminalViewBase strategy pattern
- **git**: Remove dead git ops from wsl/remote, consolidate duplicate parsers
- Inline useRefreshGitInfo pass-through hook
- **panel**: Introduce useUnifiedProjectList hook, simplify ProjectsPanel
- Migrate crate::models imports to canonical domain paths, remove models shim
- Simplify useKeyboardShortcuts — targeted store reads, use unified project list
- Simplify useAheadBehindSync — use unified commands.getAheadBehind()
- Centralize file-changed event listeners into shared useFileChangedEvent hook
- Delete useDelayedInit, extract shared fileTree utils; fix useFileTabRefresh WSL/Remote support
- Flatten AppModals props, delete useAppModalsProps adapter
- Extract useBrowserPicker from useBrowserPanel god hook
- Add unified path to useDiffData, add getFileDiff to ProjectCommands
- **git**: Consolidate command modules and remove unified_ prefix
- **agent**: Extract AgentManager to dedicated module and improve error handling
- Unify design tokens and clean up legacy CSS
- **workspace**: Restructure command modules and extract services
- **workspace**: Eliminate workspace module, split into domain-aligned modules
- Unify command registration and transport patterns
- **frontend**: B0 - 创建目录骨架 + ui/ 层迁移
- **frontend**: B1 - shared/ 基础层迁移
- **frontend**: B2 - shared/store/ 迁移 appViewStore + dockStore
- **frontend**: B3 - shared/hooks/ 迁移 useKeyboardShortcuts + useToast
- **frontend**: B4 - shared/contexts/ 迁移 app-context + sidebar-context
- **frontend**: B5 - layout layer migration
- **frontend**: B6 - features/browser/ migration
- **frontend**: B7 - features/skill/ migration
- **frontend**: B8 - features/task/ migration
- **frontend**: B9 - features/file/ migration
- **frontend**: B10 - features/terminal/ migration
- **frontend**: B11 - features/git/ migration
- **frontend**: B12 - features/settings/ migration
- **frontend**: B13 - features/editor/ migration
- **frontend**: B14 - features/agent/ migration
- **frontend**: B15 - features/connection/ migration
- **frontend**: B16 - features/project/ migration
- **frontend**: B17 - features/session/ migration
- **frontend**: B18 - app/ layer migration
- **frontend**: B19 - cleanup compatibility stubs
- **frontend**: B19 — complete feature-based migration cleanup
- **trellis**: Architecture-compliance-refactor
- Move cross-domain editor state from app/ to shared/ to fix feature→app violations
- Move src/types/ into shared/types/ for FSD layer alignment
- Split src-tauri into common/ (infrastructure) and root (business domain)
- Move editor from app/ back to features/editor/
- Rename UnifiedTabBar/Item to TabBar/Item (drop redundant prefix)
- Rename UnifiedDiffTable → DiffTable, useUnifiedProjectList → useProjectList
- Drop Unified prefix from domain types and functions
- **watcher**: Only watch active project; improve exit diagnostics
- **project**: 简化 Add Local Project 流程，选完目录直接添加
- **project**: Replace custom drag with @dnd-kit
- **lsp**: Redesign LSP architecture with plugin system and @codemirror/lsp-client
- **conversation**: Remove divider line between sub-messages
- **pr**: Remove Write/Preview tabs from comment input
- Remove old AppToast, notifications now only through new system
- 统一 ahead/behind 数据源为 useGitStore，消除侧边栏与 commit panel 不同步
- **pr**: Trait-based multi-provider PR backend + GhCli utility
- **executor**: Replace exec_local/wsl/ssh with ExecTarget factory + exec_on
- **git**: Async GhCli/PrProvider/PR dispatch + cache helpers
- **transport**: Async Git stdin + remote helpers
- **theme**: Async WSL theme helpers + service + terminal commands
- **git**: Unify Git stdin execution path, remove Base64 pipeline
- Unify project selection + eliminate dual-track WSL/Remote state
- Env-scatter-cleanup C1-C4
- Env-scatter-cleanup C5 - naming cleanup
- Move gh.rs from common/utils/command to common/git
- **terminal**: 9 commands → 3, single create/resize/close routed by project env
- Move StatusBar to features/status-bar and fix ESLint issues
- **runtime**: Introduce AppRuntime business executor (Scheme C)
- **lsp**: AppRuntime scheduling and live open-file resolve
- **runtime**: Migrate skill and agent spawn_blocking to AppRuntime
- **dap,exec**: Layered DAP plugins and target-scoped checks
- **exec,lsp**: Require project env and drop host-only shortcuts
- **lsp**: Split session from manager and unify install recipes
- **lsp**: Extensible language plugins and layered session modules
- **skill**: Rename 'Install Skills' to 'Marketplace'
- **agent**: Unify agent skill path into customAgents, remove agentSkillPathOverrides
- **task**: Make Console a read-only output view over task runs
- **conversation**: Unify message layout and polish viewer chrome
- **ui**: Share add project menu
- **layout**: Move feature coordination out of layout into app
- **dock**: Split panel registry to break shared/layout cycle
- **conversation**: Format adapters and manager
- **diff-toolbar**: Remove 'Combined' label, IDEA-style flat layout
- **diff**: Rename History single-file Diff tab to 'History Diff'
- **lint**: Eliminate unwrap_used and expect_used clippy warnings
- **lint**: Resolve must_use_candidate across the codebase
- **lint**: Resolve all remaining clippy warnings
- **lint**: Auto-fix Phase 1 - import/order, no-duplicates, prettier, no-useless-escape, prefer-const
- **lint**: Phase 2 - 295 ESLint errors fixed
- **lint**: Phase 4a - partial React 19 + test fixes
- **lint**: Phase 4b - remaining React 19 + test fixes
- **lint**: Phase 3a - store migration to shared/
- **lint**: Phase 3b - remaining architecture violations
- **rust**: Split file operation commands from git::commands into file::commands
- **ui**: Optimize ChangesList file display with modern style
- **editor**: Genericize TabItem and extract editor leading renderer
- **editor**: Scope handleCloseTab to tabKey context
- **dock**: Remove dead DockZoneTabs and drag-to-re-dock code
- **lsp**: Complete SRP split and review fixes
- Completely replace ToolAdapter with AgentPlugin
- **git**: Split CommitList into hooks + presentational components
- **git**: Unify type imports via feature facade
- **exec**: Unify command execution across Local/WSL/SSH
- **library**: Remove dead LibraryHeader component
- **library**: Consolidate mcp/skill modules into library domain
- **browser**: Extract service modules and remove redundant compensation
- **styles**: Split monolithic CSS into layered tokens/base/components
- **file**: Rebuild file tree as flat dir cache to stop root refresh clobbering
- **features**: Enforce import/export firewall and store direct-import convention
- **editor**: Decompose FileEditor and extract tab ops hooks
- **store**: Remove shared store barrel, import stores directly
- **test**: Isolate url_validator tests from real user data

### 📚 Documentation

- Update README license to Apache 2.0 and trim redundant sections
- Rewrite README header with better project description and badges
- Add chinese-input-fix.md
- Update README and REQUIREMENTS to reflect current feature set
- Switch README to English as primary, add Chinese version and preview images
- Update SESSION_CONTEXT.md with session 3 discoveries and completed work
- Add frontend development conventions and session 4 context
- Update SESSION_CONTEXT.md with session 5 agent icons and SVG icon system
- Update README and session context for session 6 changes
- Update README and SESSION_CONTEXT for session 7 features
- Sync REQUIREMENTS.md with codebase, add AGENTS.md, update SESSION_CONTEXT
- Add Tauri 2 security and API layer specs
- Add main terminal management design spec and implementation plan
- Add sidecar sidebar redesign spec
- Update PR#9 prd.md and task.json to reflect actual implementation
- Update skill panel PRD and add copilot agent icon
- **spec**: Add activeTabId sync invariant to state management spec
- **spec**: Update backend directory structure spec with uri_scheme and browser modules
- **spec**: Capture trust-discriminating fields and FE/BE list drift
- **spec**: Capture cross-domain shared slice + adapter wrapper patterns
- **spec**: Capture per-project metadata extension + save semantics patterns
- Add unified domain model language (CONTEXT.md)
- Add Chinese translation of domain model (CONTEXT_CN.md)
- Add architecture optimization plan
- Add architecture optimization implementation plan
- Update backend directory structure spec for Phase 1 changes
- Setup agent skills config, rewrite CONTEXT.md as domain glossary, add ARCHITECTURE.md
- Add development spec with ESLint/arch constraints and project structure guides
- Sync spec with codebase — ESLint config, naming convention, directory tree
- Sync spec with backend common/ architecture refactor
- Rewrite §8 as normative specification for backend three-layer architecture
- Sync ARCHITECTURE.md with backend common/ split and frontend shared/ migration
- **spec**: Add conversation adapter spec
- Add trellis task - git provider detection
- Update trellis task artifacts for git-provider-detection
- Update LSP build fix task — document root cause, exec_from_path plan, and WSL/SSH gap
- Add executor-optimization task planning artifacts
- Complete SSH executor state machine task artifacts
- Update remaining child task planning artifacts
- Record session 86 - project selection unification
- **task**: Add PR list error UX trellis task
- Add Rust doc comments to all backend modules — eliminate missing_documentation warnings
- **conversation**: Document multi-agent history adapter contracts
- **spec**: Record Git Control Diff tab title convention
- **spec**: Record Git Control tabbed shell pattern and keyboard shortcut scoping
- **spec**: Record TabItem pointer isolation and generic pattern
- Sync AGENTS.md and CLAUDE.md with actual project structure
- Add architecture principles and TDD development mode to guidelines
- Update trellis-check skill and agents with LSP review findings
- **spec**: Record browser per-project isolation contract and zustand action naming lesson
- **trellis**: Track cmd+w tab close agent leak task
- **trellis**: Track drag tab to pin task
- Add bilingual contributing guide
- Add license, code of conduct, and issue/pr templates

### ⚡ Performance

- Non-recursive watcher + 10s polling for deep file changes
- Optimize React memoization, Rust I/O, Git diff, CSS, and Vite config
- Add React.memo, replace any types, extract inline styles to CSS
- Optimize startup by lazy-loading git info, async agent check, fix diff indentation
- Optimize commit panel loading with async diff stats and split refresh
- Replace debouncer with throttle scheduler and git status worker
- Commit panel instant load
- 项目/worktree 切换从多轮渲染优化为单轮渲染
- **store**: Add useShallow to 11 high-frequency object/array selectors
- **lsp**: Async requests, shared client pool, skip double-serialization
- **pr**: Lazy-load pull requests only when panel is activated
- Optimize PR files changed tab loading

### 🎨 Styling

- Add WSL and Remote dialog styles
- Show sidebar action buttons on hover instead of always visible
- Unify branch badge style, add hover title for truncated names
- Apply cargo fmt to git_fetcher.rs
- **ui**: Narrow toolbar width from 48px to 36px, IDEA 2026 style
- **git-panel**: Use CSS variable font size in commit and log panels
- **dock**: Adjust island gaps and toolbar width for better visual balance
- **browser**: Remove bottom border from browser toolbar
- **uri-scheme**: Apply cargo fmt to uri_scheme.rs
- **ui**: Replace RefreshCw with CloudDownload in BranchInfo fetch button
- **ui**: Replace hardcoded opacity values with design tokens
- **lsp**: Redesign hover tooltip UI with rounded corners fix and full markdown styling
- **diff**: Convert AI buttons to icons and fix accent color
- **conversation**: Icon-only buttons with title tooltip
- Cargo fmt — inline function signatures, flatten single-element vecs, reorder module exports
- **settings**: Restyle Language Servers panel to match theme
- **editor**: Thicken CodeMirror caret for easier visibility
- **layout**: Tighten island gaps between dock and editor panes
- **debug**: Use muted gray for default Debug Console output
- **debug**: Use terminal font family in Debug Console
- **debug**: Apply terminalFontSize from config to Debug Console lines
- **debug**: Show Bug icon before Debug panel title
- **skill**: Align Skills UI with IDE density and theme
- **skill**: Skills Manager layout with themed card grid
- **skill**: Align library cards with Skills Manager reference
- **skill**: Compact market grid, uninstall, and theme-aligned accents
- **skill**: Polish skill dropdown menus to match app chrome
- **rust**: Apply rustfmt formatting
- **git**: CommitList file row flex layout with tooltips
- **lint**: Apply prettier --fix to all src/ files
- **lint**: Apply eslint --fix for import/order
- 系统浏览器图标改为 ExternalLink
- Fix import order and prettier formatting across frontend
- **skill**: Fix prettier formatting
- **skill**: Fix prettier formatting in SkillCard
- **skill**: Fix prettier formatting
- **skill**: Fix prettier formatting

### 🧪 Testing

- Add unit tests with Vitest and Rust built-in testing
- Add backend unit test scaffolding and testability improvements
- Add frontend unit test scaffolding with 126 test cases
- Add P3 component tests for FileTree, DiffView, SettingsPanel
- **hooks**: Add remote/wsl agent and terminal tab tests
- Add tests for editorStore and useUnifiedProjectList
- **conversation**: Add integration test for real Claude Code directory structure
- **conversation**: Add resume command tests for all 7 agents + fix adapter consistency
- **project**: Add coverage for agent split button
- **store**: Cover dockStore tab toggle + isAppView guard

### ⚙️ Miscellaneous Tasks

- Remove accidental canvas dev dependency
- Update Cargo.lock with libc dependency
- Add GitHub Actions workflow for multi-platform builds (Windows/macOS/Linux)
- Only trigger build on tag push, add separate CI check for PRs
- Update tauri-action to v0.6.2 to fix release upload
- Add releaseAssetNamePattern to include version in release file names
- Bump version to 1.0.2
- Bump version to 1.0.3
- Remove dead code and suppress false positive warnings
- Remove accidental .bak file
- **task**: Archive 00-bootstrap-guidelines
- **task**: Archive 04-05-backend-unit-test-plan
- Split frontend and backend lint/test into parallel jobs
- Exclude test directories from tsconfig build config
- Improve CI workflow with dependency management and coverage reports
- Adjust workflow triggers
- Remove coverage report from frontend test
- Ignore generated Tauri schemas
- **trellis**: Add IME cursor position analysis task and PRD
- **task**: Archive 04-08-04-08-branch-display
- **task**: Archive 04-09-multi-side-terminal
- **task**: Archive 04-11-refactor-app
- Add tag trigger and auto-generate release notes for GitHub Releases
- **task**: Archive 04-11-quick-worktree
- Remove unused css_classes.txt
- **task**: Archive 04-12-worktree-diff-preview
- Update .gitignore
- **task**: Archive 04-12-enhance-titlebar-tabs
- **task**: Archive 04-13-fix-agent-compile
- **task**: Archive 04-13-04-13-agent-detect-macos
- Merge main branch and add shadcn/ui components
- **task**: Archive 04-13-resolve-merge-conflicts
- **task**: Archive 04-13-one-dark-pro-theme
- **task**: Create 04-14-files-panel task with PRD and context
- **task**: Archive 04-14-files-panel
- **task**: Archive 04-14-agent-visibility
- **task**: Create 04-15-font-size-split task with PRD
- **task**: Update 04-15-font-size-split task context and mark completed
- **task**: Archive 04-15-font-size-split
- **task**: Archive 04-15-markdown-preview-enhancement
- **task**: Create git commit panel feature task
- **task**: Create skill management feature tasks
- Mark PR#01 skill data model as completed
- **task**: Archive 04-15-skill-pr01-data-model
- **task**: Archive 04-16-skill-pr09-local-skill-panel
- **task**: Archive 04-15-skill-pr02-skill-store
- **task**: Create skill card display feature tasks
- Add .snow to gitignore
- **task**: Archive 04-17-terminal-split
- Archive task and record session
- **task**: Archive 04-20-god-component-refactor
- **task**: Finalize archived phase metadata
- Record session and archive task
- Record session and archive task
- Record session and archive task
- Record session progress
- **task**: Archive 04-21-context-splitting
- Record session progress
- **task**: Archive 04-15-skill-pr03-scanner-installer
- **task**: Archive 04-16-skill-pr12-marketplace-backend
- **task**: Archive 04-16-skill-pr13-marketplace-ui
- Remove unused skill migration and installer code
- **task**: Archive 04-21-04-21-backend-directory-refactor
- **task**: Archive 04-22-lib-commands-refactor
- **task**: Archive 04-23-merge-conflict-resolve
- **task**: Archive 04-23-wsl-ssh-changes-layout
- Update .gitignore with common IDE directories
- **task**: Archive 04-23-fix-last-tab-close
- **task**: Archive 04-07-ime-cursor-position
- **task**: Archive 04-26-settings-full-page
- **task**: Archive 04-27-terminal-fast-refresh-exports
- **task**: Archive 04-28-fix-ssh-auth-on-restart
- **docs**: Update index.png preview screenshot
- **task**: Archive 05-03-refactor-command-exec
- **task**: Archive 05-07-project-drag-sort
- Update pnpm version to 10.33.4 and add .pi / .pnpm-store to gitignore
- **trellis**: Migrate from 0.4.x to 0.5.4
- **task**: Archive 05-07-migrate-to-0.5.4
- **task**: Archive 05-08-unified-tab-01-types-store
- **task**: Archive 05-08-unified-tab-02-tabbar
- **task**: Archive 05-08-unified-tab-03-file-migration
- **task**: Archive 05-08-unified-tab-04-terminal-migration
- **task**: Archive 05-08-unified-tab-05-diff-integration
- **task**: Archive 05-08-unified-tab-06-cleanup
- **task**: Archive 05-08-unified-tab-system
- **task**: Archive 05-08-fix-auto-terminal-activate
- **task**: Complete and archive 04-05-frontend-unit-test-plan
- **trellis**: Update to v0.5.10 - add inline dispatch mode support and safe commit
- **task**: Archive 05-09-dock-layout-design
- Archive task 05-09-dock-layout-design and record session
- **task**: Add trellis task for html-preview feature
- Delete task
- **task**: Archive 05-14-task-runner
- **task**: Archive 05-16-nerd-font-fallback
- **task**: Archive 05-15-exit-cleanup-optimization
- **task**: Archive 05-16-files
- **task**: Archive 05-16-pi-theme-settings-pi-settings-json-theme
- **task**: Archive 05-16-commit-diff-refresh-watcher
- **task**: Archive 05-17-realtime-git-watcher
- **task**: Archive 05-17-realtime-git-watcher-v2
- **task**: Update commit-panel-instant-load prd with 10 slices
- **task**: Archive 05-17-commit-panel-instant-load
- **task**: Archive 05-17-project-worktree-switch-optimization
- Mark task 05-15-terminal-links-browser as completed
- **task**: Archive 05-15-terminal-links-browser
- **task**: Archive 05-15-browser-element-picker
- **task**: Clean up archived task source files
- **task**: Archive 05-18-settings-panel-app-level-view
- **task**: Archive 05-18-settings-project-panel
- **task**: Archive 05-18-project-list-redesign-v1-reference
- **task**: Archive 05-19-project-avatar-color-customization
- Restrict CI trigger to tag pushes only
- **task**: Archive 05-21-phase-0-5-implementation-plan
- **task**: Archive 05-25-phase-1b-theme
- **task**: Archive 05-25-phase-2a-prop-phase-1-2
- **task**: Archive 05-25-phase-2b-useappcontainer-bag-1-bag-3-bag-4
- **task**: Archive 05-25-phase-3a-terminal-wsl-remote
- **task**: Archive 05-25-phase-3b-prop-phase-3-4-sharedpaneprops
- **task**: Archive 05-25-phase-4-store-appstore-822-6-slice
- **task**: Archive 05-25-phase-5-git-transport-trait-commands
- **task**: Archive 05-26-phase-5-followup-git-operations-rs
- **task**: Archive 05-26-phase-3a-2-local-terminalview-terminalviewbase
- **task**: Archive 05-26-phase-4-retry-zustand-5-store-useshallow
- **task**: Archive 05-27-git-unification-delete-old-commands-switch-frontend-to-unified
- **task**: Archive 05-27-decompose-god-hook
- **task**: Archive 05-27-unify-terminalview
- **task**: Archive 05-27-dedup-git-impl
- **task**: Archive 05-27-inline-refresh-git
- **task**: Archive 05-27-unify-projects-panel
- **task**: Archive 05-27-migrate-models-imports
- Delete dead code — orphaned useConnectionWorktreeState hook and unused define_unified_command macro
- **task**: Archive 05-27-dead-code-cleanup
- **task**: Archive 05-27-error-handling-gaps
- **task**: Archive 05-27-fix-keyboard-shortcuts
- **task**: Archive 05-27-aheadbehind-unified
- **task**: Archive 05-27-centralize-file-events
- **task**: Archive 05-27-add-critical-tests
- **task**: Archive 05-27-quick-wins-round3
- **task**: Archive 05-27-fix-file-tab-refresh
- **task**: Archive 05-27-flatten-appmodals
- **task**: Archive 05-27-shared-agent-skeleton
- **task**: Archive 05-27-extract-browser-picker
- **task**: Archive 05-27-fix-transport-bypass
- **task**: Archive 05-27-simplify-diffdata
- Remove all dead code — 15 Rust warnings fixed, 14 frontend items removed
- **task**: Archive 05-27-remove-dead-code
- Remove temp fix-imports scripts
- **spec**: Update quality guidelines for ESLint + Clippy setup
- **task**: Archive 05-29-phase1-quality-gates
- **task**: Archive 05-29-phase2-backend-layering
- **task**: Archive Phase 3 tasks
- **task**: Archive 05-29-architecture-compliance-refactor
- **task**: Archive Phase 4
- **task**: Archive 05-29-feature-based-b18-b19-types-test
- **task**: Archive 05-29-fix-imports-for-project-feature-migration
- **task**: Archive 05-29-fix-imports-for-session-feature-migration
- **task**: Archive 05-29-fix-skill-imports
- **task**: Archive 05-29-phase4-eliminate-unwrap
- **task**: Delete expired task
- **task**: Archive 05-30-spec-compliance-audit
- Move main.tsx and vite-env.d.ts to src/ root
- **task**: Archive 05-31-phase-a-cross-domain-rust-cleanup-git-agent-and-file-git
- **task**: Archive 05-31-phase-b-infrastructure-cleanup-core-db-rs-naming-visibility
- **task**: Archive 05-31-phase-c-eslint-rules-lib-rs-deny-spec-alignment
- Align codebase with dev-spec — barrel files, ESLint zones, dead code cleanup
- Merge shared/types into src/types, delete orphan directory
- **claude**: Add design-md skill (Apple design language reference)
- **trellis**: Record work-in-progress for 06-01 dark theme + editor group layout tasks
- **trellis**: Record 06-01-watcher-only-active-project task
- **task**: Archive 06-01-watcher-only-active-project
- **trellis+ui**: Record 06-01 task progress; simplify TitleBar; align dark theme
- **task**: Archive 06-01-align-dark-theme-with-apple-design-md-color-system
- **task**: Archive 06-01-dark
- **task**: Archive 06-01-editorgrouplayout
- **task**: Archive 06-01-panel
- **task**: Archive 06-01-remove-project-name-and-branch-name-from-titlebar
- **task**: Archive 06-01-set-active-project-watcher-watch
- **task**: Archive add-project-delete-confirmation and replace-worktree-confirm-dialog
- **task**: Archive 06-02-add-local-project-modal
- **task**: Archive 06-02-terminal-scroll-to-bottom-button
- **task**: Archive 06-02-replace-custom-drag-with-dnd-kit
- **task**: Archive 06-03-fix-dnd-kit-blocking-project-item-clicks
- **task**: Archive 07-03-editor-diff-ai-selection
- **task**: Archive 07-06-lsp-phase
- **trellis**: Add task tracking for conversation history feature
- **task**: Archive 07-08-conversation-backend
- **task**: Archive 07-08-conversation-adapters
- **task**: Archive 07-08-conversation-frontend
- **task**: Archive 07-08-conversation-integration
- **task**: Archive 07-08-conversation-history
- **task**: Archive 07-09-conversation-title-normalize
- Record session 76 - conversation title normalization
- Finalize task archive
- **task**: Archive 07-09-view-page-ux
- Record session 77 - view page UX optimization
- Session record 78 - fix OpenCode adapter rewrite
- **task**: Archive 07-09-07-09-fix-opencode-adapter
- **task**: Archive 07-10-lsp-stability-fix
- Clean up stale lsp-stability-fix task files from tracking
- **task**: Archive 07-10-terminal-file-links
- Clean up prototype files and update .gitignore
- **task**: Archive 07-13-git-push-https-auth
- **task**: Archive 07-12-git-push-auth-handling
- Reduce push/network timeout from 60s/180s to 30s
- **task**: Archive 07-13-notification-system
- **task**: Archive 07-13-git-provider-detection
- Add mimo agent icon asset
- **task**: Archive 07-16-c1-session-schema-flatten
- **task**: Archive 07-16-c2-backend-fileio-unify
- **task**: Archive 07-16-c5-naming-boundary-cleanup
- **task**: Archive remaining env-scatter tasks (C3, C4, parent)
- **task**: Archive 07-15-p6-consumer-migration
- **task**: Archive 07-15-project-unification
- **task**: Archive 07-15-async-executor-contract
- **task**: Archive 07-15-migrate-executor-callers
- **task**: Archive completed tasks (project-unification, pr-detail-tabs, executor children)
- **task**: Delete abandoned tasks (dap-phase, async-gh-pr-chain, migrate-ai-commit-wsl)
- **task**: Archive 07-14-07-14-lsp-build-fix
- **task**: Archive 07-14-lsp-build-fix (completed)
- **task**: Archive 07-15-unify-git-stdin-execution
- **task**: Archive executor tasks
- **task**: Archive editor-lsp-dap (all children resolved)
- **task**: Archive 07-17-pr-list-error-ux
- **task**: Archive 07-22-project-skills-relation-ui
- **trellis**: Archive agent-conversation-history-extensibility task
- **task**: Archive 07-20-skill-usable-closed-loop
- **task**: Archive 07-24-layout-architecture-cleanup
- **task**: Archive 07-24-dock-registry-architecture
- **task**: Init 07-24-git-log-panel-refactor
- **task**: Archive 07-24-git-log-panel-refactor
- Archive task 07-25-diff-tab-ui-modernization
- **task**: Archive 07-25-07-25-git-control-panel
- **task**: Archive 07-26-terminal-space-fix
- **task**: Archive 07-26-git-changes-undo-support
- **task**: Archive 07-26-07-26-notification-copy-fix
- Add lefthook pre-commit checks for frontend and rust
- **task**: Archive 07-26-new-action-menu
- **task**: Archive 07-27-split-file-commands-from-git
- **task**: Archive 07-27-optimize-changes-list-style
- **task**: Archive 07-27-unify-tab-system
- Record branch-switcher session and mark task completed
- **task**: Archive 07-27-branch-switcher
- Rustfmt fix
- **task**: Archive 07-29-lsp-status-redesign
- **task**: Archive 07-28-agent-split-button
- **task**: Archive 07-28-redesign-project-onboarding-guide-pages
- **task**: Archive 07-30-lsp-critical-stability
- **task**: Archive 07-30-lsp-review-fixes
- **task**: Archive 07-30-lsp-review-remediation
- **task**: Archive 07-30-lsp-frontend-cleanup
- **task**: Archive remaining LSP subtasks
- Archive LSP polish and robustness tasks
- **task**: Archive 07-29-resource-library
- **task**: Archive 07-30-resource-library-p2
- **task**: Archive 07-30-agent-plugin-system
- **task**: Archive 07-30-mcp-commands-resources
- **task**: Archive 07-30-tooladapter-replace-schema
- **task**: Archive 07-30-agent-config-schema
- **task**: Add ui-design-audit and unified-task-hub plans
- **task**: Archive 07-31-git-history-virtual-scroll
- Record session 109
- **task**: Archive 07-31-git-history-virtual-scroll
- **task**: Archive 07-31-refactor-split-commitlist-into-hooks-presentational-component
- Record session 110 + spec testing pitfalls
- **task**: Archive 08-02-resource-library-redesign
- **gitignore**: Ignore .workbuddy and fix missing trailing newline
- **lint**: Fix import order and formatting in library files
- **task**: Archive 08-02-mcp-marketplace
- **task**: Archive 08-03-mcp-tag-agent-project
- 忽略 .grok 本地会话数据目录
- Add commitlint with lefthook for commit message validation
- Add neeko-check and neeko-commit skills
- **task**: Archive 08-05-intellisense-component-redesign
- **trellis**: 记录 IntelliSense 补全重构会话日志
- **task**: Archive 08-05-root-create-no-indent
- **task**: Archive 08-05-browser-per-project
- **trellis**: Record browser per-project isolation session log
- **task**: Archive 08-06 browser-module-audit-fixes subtasks
- **task**: Archive 08-06-browser-module-audit-fixes parent
- **trellis**: Record browser module audit fixes session log
- **task**: Archive 08-07-fix-cmdw-tab-close-agent-leak
- **trellis**: Record PTY reaper session log
- **task**: Archive 08-07-08-07-fix-git-status-race
- **task**: Track find-in-files search task
- **task**: Archive 08-10-search-find-in-files
- Ignore .zcode tool directory
- Add license field to Cargo.toml
- Release v1.0.5

### ◀️ Revert

- Remove Ctrl+C interception from main terminal

### del

- Todo

### enhance

- AgentSelector
- .claude

### format

- Normalize quotes and indent in ActivityBar and AppLayout

### merge

- Resolve conflicts between enhance/ui_clean_code and main
- Resolve conflicts with upstream/main
- Unify command execution across Local/WSL/SSH into main

### release

- V1.0.4

### skill

- Add ui-ux-pro-max skill

### spec

- Trellis init
- Bootstrap frontend/backend/unit-test development guidelines
- **backend**: Add window lifecycle guide documenting Cmd+W fix

### update

- Trellis

### wip

- Original-before-lsp-merge (temp)

### ﻿fix

- **terminal**: Adapt selection and tab colors to app theme

### ﻿refactor

- **codemirror**: Use createTheme for dynamic theme switching


