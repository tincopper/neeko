# Implement: derived work during IME composition

## Ordered checklist

1. Start from `research/perf-before.md` and identify measured long tasks/request/build consumers. Do not expand scope based on static grep alone.
2. Add red scheduler tests for composition pause beyond debounce: no hierarchy query/full parse/expensive build before settle, one final run after settle, stale result dropped.
3. Extend the shared debounce/scheduler entry point with the local gate; preserve latest-wins, docGen, signature, active/quiescent and destroy behavior.
4. Apply to hierarchy loader first; then run markers/blocked breakpoint refresh only where baseline evidence requires it.
5. Add targeted projection/gutter changes for measured comment translation/diagnostic/marker DOM costs, keeping StateField position mapping active and extension identities stable.
6. Add negative tests: non-composition edit/effect still refreshes; read-only/non-runnable/non-active gates retain original behavior; other views are not blocked.
7. Run mutation checks by removing the composition early-return and verifying the new tests turn red.
8. Compare `research/perf-after.md` against the same baseline conditions and hand the parent task the remaining manual cases.

## Validation

- During implementation: targeted scheduler test file only.
- Child wrap-up: `pnpm check:quick` once after accumulated changes.
- Parent task owns Tauri manual profile and final cross-layer integration.

## Risks / rollback

The main risk is stale decorations or hidden-tab projection ownership. Preserve existing map/invalidation and active-owner checks; roll back individual consumer gates rather than weakening the shared composition boundary if a visual regression appears.
