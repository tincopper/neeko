# T5 Implement

1. 先写 `tools/guards/checks/check_editor_perf_contracts.py` 的最小骨架 + tests（红）：
   - `tools/guards/tests/test_check_editor_perf_contracts.py` 正/反例；
2. 实现四条判据 + 白名单；`python3 -m unittest`/guards 自测绿；确保当前仓库不误报。
3. 新建 `src/dev/editorPerfBench.ts`（收敛版基准）+ `debugBridge.ts` DEV 懒加载；删旧的临时痕迹。
4. 新增 `.trellis/spec/frontend/editor-performance.md` 并更新 `index.md`。
5. 跑 `pnpm check:quick`（含新护栏 + guards 自测）与相关单测。

验证：`pnpm check:quick` · `python3 tools/guards/run.py list | grep check_editor_perf_contracts`
