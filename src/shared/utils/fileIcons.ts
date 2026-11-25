const ICON_BASE = '/icons/';

export function getFileIcon(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const name = filename.toLowerCase();

  if (name === 'cargo.toml') return 'toml';
  if (
    name === 'cargo.lock' ||
    name === 'package-lock.json' ||
    name === 'pnpm-lock.yaml' ||
    name === 'yarn.lock'
  )
    return 'lock';
  if (name === 'package.json') return 'json';
  if (name === 'dockerfile' || name.startsWith('dockerfile.')) return 'docker';
  if (name === '.gitignore' || name === '.gitattributes' || name === '.gitmodules') return 'git';
  if (
    name === '.eslintrc' ||
    name.startsWith('.eslintrc') ||
    name === 'eslint.config.js' ||
    name === 'eslint.config.ts'
  )
    return 'eslint';
  if (name === '.env' || name.startsWith('.env.')) return 'config';
  if (name === 'tsconfig.json' || name.startsWith('tsconfig.')) return 'config';
  if (name === 'vite.config.ts' || name === 'vite.config.js') return 'config';
  if (name === 'tailwind.config.ts' || name === 'tailwind.config.js') return 'config';
  if (name === 'readme.md' || name === 'readme') return 'markdown';
  if (name === 'changelog.md' || name === 'changelog') return 'changelog';
  if (name === 'makefile' || name === 'cmake') return 'config';

  switch (ext) {
    case 'rs':
      return 'rust';
    case 'ts':
      return 'typescript';
    case 'tsx':
      return 'react-typescript';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'jsx':
      return 'react';
    case 'svelte':
      return 'svelte';
    case 'vue':
      return 'vue';
    case 'astro':
      return 'astro';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
      return 'css';
    case 'scss':
    case 'sass':
    case 'less':
      return 'sass';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'toml':
      return 'toml';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'xml':
      return 'xml';
    case 'csv':
      return 'csv';
    case 'md':
    case 'mdx':
      return 'markdown';
    case 'py':
      return 'python';
    case 'go':
      return 'go';
    case 'java':
      return 'java';
    case 'kt':
    case 'kts':
      return 'kotlin';
    case 'cs':
      return 'cs';
    case 'cpp':
    case 'cc':
    case 'cxx':
      return 'cpp';
    case 'hpp':
    case 'hxx':
      return 'cpp-header';
    case 'c':
      return 'c';
    case 'h':
      return 'c-header';
    case 'swift':
      return 'swift';
    case 'rb':
      return 'ruby';
    case 'php':
      return 'php';
    case 'lua':
      return 'lua';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
      return 'config';
    case 'ps1':
      return 'powershell';
    case 'bat':
    case 'cmd':
      return 'powershell';
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'ico':
    case 'svg':
    case 'bmp':
      return 'image';
    case 'ttf':
    case 'woff':
    case 'woff2':
    case 'otf':
      return 'font';
    case 'mp3':
    case 'wav':
    case 'ogg':
    case 'flac':
      return 'audio';
    case 'lock':
      return 'lock';
    case 'db':
    case 'sqlite':
    case 'sql':
      return 'database';
    case 'wasm':
    case 'exe':
    case 'dll':
    case 'so':
      return 'binary';
    default:
      return '_file';
  }
}

export function fileIconSrc(filename: string): string {
  return `${ICON_BASE}${getFileIcon(filename)}.svg`;
}

/**
 * 围栏代码块的**语言标记** → 文件图标（markdown 预览的 header 用）。
 *
 * 为什么不直接 `fileIconSrc(lang)`：
 * - 语言标记不是文件名（`ts` / `rs` / `text` 都没有扩展名形态），`getFileIcon` 会一律回退 `_file`；
 * - 同一语言有多种写法（`ts` / `typescript`、`sh` / `bash`），别名必须归一。
 *
 * 归一后**复用** `getFileIcon` 的扩展名表，而不是另写一张「语言 → 图标」表 ——
 * 两份映射必然漂移（新增语言只改一处时，文件树与代码块会出现两个图标）。
 * 未知语言回退 `_file`（与文件树同一兜底），不返回空串 —— 空 `src` 在 webview 里是裂图。
 */
const LANG_ALIASES: Record<string, string> = {
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  js: 'js',
  javascript: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  rs: 'rs',
  rust: 'rs',
  py: 'py',
  python: 'py',
  rb: 'rb',
  ruby: 'rb',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  shell: 'sh',
  console: 'sh',
  yml: 'yml',
  yaml: 'yml',
  md: 'md',
  markdown: 'md',
  htm: 'html',
  html: 'html',
  scss: 'scss',
  sass: 'scss',
  less: 'scss',
  hpp: 'hpp',
  cxx: 'cpp',
  cc: 'cpp',
  cpp: 'cpp',
  kt: 'kt',
  kotlin: 'kt',
  cs: 'cs',
  csharp: 'cs',
  ps1: 'ps1',
  powershell: 'ps1',
  bat: 'ps1',
  cmd: 'ps1',
  dockerfile: 'dockerfile',
  docker: 'dockerfile',
  jsonc: 'json',
  json: 'json',
  toml: 'toml',
  ini: 'toml',
  xml: 'xml',
  sql: 'sql',
  diff: 'diff',
};

/** 围栏语言标记 → 图标文件名；未识别的语言回退 `_file`。 */
export function codeLanguageIcon(lang: string): string {
  const key = lang.trim().toLowerCase();
  if (!key) return '_file';
  // 语言本身已是扩展名（`c` / `go` / `java` / `css` …）时直接用；否则过别名表
  const ext = LANG_ALIASES[key] ?? key;
  return getFileIcon(`code.${ext}`);
}

export function codeLanguageIconSrc(lang: string): string {
  return `${ICON_BASE}${codeLanguageIcon(lang)}.svg`;
}
