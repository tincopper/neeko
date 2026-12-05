/**
 * 层级 lens 的两个**就绪判据**（design §2 的「服务器自述支持 + quiescent」）。
 *
 * 抽成独立模块的理由不是「为了短」，而是这两个判据有**两类消费者**：
 * - 装配门控（React hook，决定注册不注册 contribution）；
 * - 运行期门控（CodeMirror 调度器，决定这一轮发不发请求）+ 「变为静默」通知。
 * 各写一份就会出现「hook 说就绪、调度器说不就绪」这种只在真机上才看得见的分叉。
 *
 * 全部读 `lspStore` 的**既有投影**（`sessions` / `progressTokens`），不新造就绪判据：
 * jdtls 并发多 token 时短任务先 end 会把长导入的 busy 覆盖，token 引用计数才是真 busy
 * （见 `lspStore` 的模块注释与 `LspStatusSection` 的同一判据）。
 */
import { lspServerCapabilities } from '@/features/lsp/api/lspApi';
import { useLspStore } from '@/features/lsp/store/lspStore';

/**
 * 会话是否 **quiescent**：`ready` 且无进行中 progress token。
 *
 * **两个条件都必要**：`lspStore` 只在 status 事件里把 ready 降级为 indexing，
 * 而 `addProgressToken` **不改 status** ⇒ status 可能为 `ready` 而 token 非空
 * （jdtls 并发多 token 时短任务先 end 会把长导入的 busy 覆盖）。只判 status 会在
 * 长导入期间放开请求。
 */
export function readLspQuiescent(projectPath: string | null, languageId: string | null): boolean {
  if (!projectPath || !languageId) return false;
  const state = useLspStore.getState();
  const ready = state.sessions[projectPath]?.[languageId]?.status === 'ready';
  const busy = (state.progressTokens[projectPath]?.[languageId]?.length ?? 0) > 0;
  return ready && !busy;
}

/**
 * 订阅「**变为**静默」：仅在 false → true 的边沿通知一次。
 *
 * 为什么只在边沿通知：订阅回调本身是任意调用栈上的（含每次 progress report），
 * 每次都触发一轮 debounce 会让 indexing 全程不断重排（虽不发请求，但白烧定时器）。
 */
export function subscribeLspQuiescent(
  projectPath: string | null,
  languageId: string | null,
  onQuiescent: () => void,
): () => void {
  if (!projectPath || !languageId) return () => {};
  let was = readLspQuiescent(projectPath, languageId);
  return useLspStore.subscribe(() => {
    const now = readLspQuiescent(projectPath, languageId);
    if (now && !was) onQuiescent();
    was = now;
  });
}

/**
 * 服务器是否自述支持 `textDocument/implementation`（布尔投影）。
 *
 * **同键记忆**（键含会话状态）：能力在「同一会话的同一状态」内是常量，但 `FileViewer`
 * 会为每个 file tab 各探一次 —— 不记忆的话，打开十个文件就是十次 IPC。会话状态参与键，
 * 所以「从 indexing 变 ready」会自然换成新键重探，不需要失效钩子。
 *
 * 无会话 / 读失败 → `false`：后端对无会话返回 `{ implementation: false }` 而不抛错，
 * 这里再兜住传输层失败 —— 宁可零图标，也不要在不支持的语言上发请求。
 */
export async function probeImplementationSupport(
  projectPath: string,
  languageId: string,
  sessionStatus?: string,
): Promise<boolean> {
  const key = `${projectPath}|${languageId}|${sessionStatus ?? ''}`;
  let pending = probeMemo.get(key);
  if (!pending) {
    pending = readServerCapabilities(projectPath, languageId);
    probeMemo.set(key, pending);
    evictProbeMemo();
  }
  const supported = await pending;
  if (supported !== null) return supported;
  // 失败不缓存：瞬时错误（会话重建 / IPC 抖动）下一次仍要能重探。
  if (probeMemo.get(key) === pending) probeMemo.delete(key);
  return false;
}

/** 探测记忆上限：FIFO 淘汰（切项目 / 语言 / 会话状态都会产生新键）。 */
const IMPLEMENTATION_PROBE_MAX = 32;

const probeMemo = new Map<string, Promise<boolean | null>>();

/** 失败落 `null`（不抛错）：调用方按「无能力 + 不缓存」处理。 */
async function readServerCapabilities(
  projectPath: string,
  languageId: string,
): Promise<boolean | null> {
  try {
    const caps = await lspServerCapabilities(projectPath, languageId);
    return caps.implementation === true;
  } catch {
    return null;
  }
}

function evictProbeMemo(): void {
  while (probeMemo.size > IMPLEMENTATION_PROBE_MAX) {
    const oldest = probeMemo.keys().next().value;
    if (oldest === undefined) return;
    probeMemo.delete(oldest);
  }
}

/** 测试用：清空模块级记忆（生产不得调用）。 */
export function __resetImplementationProbeForTests(): void {
  probeMemo.clear();
}
