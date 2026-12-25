/**
 * 注释翻译失败诊断接线（R3.3/R3.4）：
 * - 失败时 state.failureReport 带上完整上下文与组定位；
 * - 控制台输出结构化诊断日志（无失败不输出）；
 * - transport 失败仍经通知中心上报；
 * - 新一次翻译开始时清空旧诊断，避免进度期间误导。
 */
import { javascriptLanguage } from '@codemirror/lang-javascript';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  commentTranslationField,
  type CommentTranslationEntry,
} from '@/features/editor/comment/commentTranslations';
import { commentTranslationView } from '@/features/editor/comment/commentView';
import {
  COMMENT_TRANSLATION_PROFILE,
  MemoryCache,
} from '@/features/editor/comment/translationCache';
import type { CommentTranslationDiagnosticReport } from '@/features/editor/hooks/commentTranslationDiagnostics';
import {
  __setSharedCommentCacheForTests,
  useCommentTranslateActions,
} from '@/features/editor/hooks/useCommentTranslateActions';
import { useNotificationStore } from '@/shared/store/notificationStore';
import { deferred, flushMicrotasks } from '@/testing/async';

const runMock = vi.fn();
const createTurnMock = vi.fn();
vi.mock('@/features/editor/translation/tauriTurn', () => ({
  createTauriTurn: () => {
    createTurnMock();
    return { run: runMock };
  },
}));

function makeView(doc: string) {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  return new EditorView({
    state: EditorState.create({
      doc,
      extensions: [javascriptLanguage, commentTranslationView()],
    }),
    parent,
  });
}

function entriesOf(view: EditorView): CommentTranslationEntry[] {
  return view.state.field(commentTranslationField, false)?.entries ?? [];
}

function setup(doc: string, modelId?: string) {
  const view = makeView(doc);
  const ref = { current: view };
  const rendered = renderHook(() =>
    useCommentTranslateActions({
      filePath: 'a.ts',
      projectId: 'p1',
      editorViewRef: ref,
      agentId: 'opencode',
      modelId,
      targetLanguage: 'zh-CN',
      content: doc,
    }),
  );
  return { view, rendered };
}

function diagnosticCalls(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls.filter((call) => call[0] === '[CommentTranslation] 翻译失败诊断');
}

beforeEach(() => {
  runMock.mockReset();
  createTurnMock.mockReset();
  __setSharedCommentCacheForTests(new MemoryCache());
  useNotificationStore.getState().clearAll();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useCommentTranslateActions / 失败诊断', () => {
  it('stores validation failure details and logs a structured report once', async () => {
    const doc = '// format {0} value\nconst a = 1;\n';
    runMock.mockResolvedValue(JSON.stringify(['丢了占位符']));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { view, rendered } = setup(doc, 'gpt-5');

    await act(async () => {
      await rendered.result.current.start();
    });

    const calls = diagnosticCalls(errorSpy);
    expect(calls).toHaveLength(1);
    const report = calls[0]?.[1] as CommentTranslationDiagnosticReport;
    expect(report).toMatchObject({
      filePath: 'a.ts',
      targetLanguage: 'zh-CN',
      agentId: 'opencode',
      modelId: 'gpt-5',
      profile: COMMENT_TRANSLATION_PROFILE,
    });
    expect(report.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toMatchObject({
      source: 'format {0} value',
      kind: 'validation',
      attempts: 2,
      groupKey: 1,
      fromLine: 1,
      toLine: 1,
    });
    expect(report.failures[0]?.reason).toContain('placeholder');
    expect(report.failures[0]?.rawResponse).toContain('丢了占位符');

    const state = rendered.result.current.state;
    expect(state.failed).toBe(1);
    expect(state.failureReport).toEqual(report);
    // 兼容旧行为：失败组 entry 仍带 reason，chip 可单组重试
    expect(entriesOf(view)[0]?.reason).toContain('placeholder');
    errorSpy.mockRestore();
    rendered.unmount();
    view.destroy();
  });

  it('does not log failures when the translation succeeds', async () => {
    const doc = '// some prose here\nconst a = 1;\n';
    runMock.mockResolvedValue(JSON.stringify(['这里是完整的中文译文内容']));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { view, rendered } = setup(doc);

    await act(async () => {
      await rendered.result.current.start();
    });

    expect(diagnosticCalls(errorSpy)).toHaveLength(0);
    expect(rendered.result.current.state.failed).toBe(0);
    expect(rendered.result.current.state.failureReport?.failures).toEqual([]);
    errorSpy.mockRestore();
    rendered.unmount();
    view.destroy();
  });

  it('records transport failure details and still reports through notifications', async () => {
    const doc = '// some prose here\nconst a = 1;\n';
    runMock.mockRejectedValue(new Error('agent crashed'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { view, rendered } = setup(doc, null);

    await act(async () => {
      await rendered.result.current.start();
    });

    const calls = diagnosticCalls(errorSpy);
    expect(calls).toHaveLength(1);
    const report = calls[0]?.[1] as CommentTranslationDiagnosticReport;
    expect(report.modelId).toBeNull();
    expect(report.failures[0]).toMatchObject({
      source: 'some prose here',
      kind: 'transport',
      reason: 'agent crashed',
      attempts: 1,
      groupKey: 1,
    });
    expect(report.failures[0]?.errorStack).toContain('agent crashed');

    const { notifications } = useNotificationStore.getState();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.title).toBe('注释翻译失败');
    expect(notifications[0]?.message).toContain('1 处未翻译');
    errorSpy.mockRestore();
    rendered.unmount();
    view.destroy();
  });

  it('clears the previous diagnostics when a new run starts', async () => {
    const doc = '// format {0} value\nconst a = 1;\n';
    runMock.mockResolvedValue(JSON.stringify(['丢了占位符']));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { view, rendered } = setup(doc);

    await act(async () => {
      await rendered.result.current.start();
    });
    expect(rendered.result.current.state.failureReport?.failures).toHaveLength(1);
    expect(rendered.result.current.state.failureReport).not.toBeNull();

    const turn = deferred<string>();
    runMock.mockImplementation(() => turn.promise);
    let started: Promise<unknown> | undefined;
    act(() => {
      started = rendered.result.current.start();
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.state.running).toBe(true);
    expect(runMock).toHaveBeenCalled();
    expect(rendered.result.current.state.failureReport).toBeNull();

    await act(async () => {
      turn.resolve(JSON.stringify(['这是翻译后的值 {0}']));
      await started;
    });
    expect(rendered.result.current.state.failureReport?.failures).toEqual([]);
    errorSpy.mockRestore();
    rendered.unmount();
    view.destroy();
  });
});
