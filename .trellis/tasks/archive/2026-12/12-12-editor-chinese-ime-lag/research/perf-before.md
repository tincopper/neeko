# IME performance baseline (pending manual capture)

No macOS Tauri runtime is available in the current planning environment. Do not treat this file as a measured baseline.

Before implementation, the parent task owner should capture on macOS:

- Tauri/WebView and OS versions
- System IME and third-party IME names/versions
- Build mode (dev and production), project/file/language, file line count
- LSP readiness and enabled diagnostics/hierarchy/run/Git/comment extensions
- Chrome/WebKit Performance trace with 20+ chars of continuous composition and a pause longer than 500ms
- Counts for long tasks (>8ms), full-document serializations, `didChange`, completion, semantic requests, and measured gutter/widget rebuilds
- Candidate-window/input responsiveness notes and exact reproduction steps

Use the same file, input text, IME, extension settings and build mode for the after profile. Store trace files only if repository policy allows; otherwise record trace summaries and timestamps here.
