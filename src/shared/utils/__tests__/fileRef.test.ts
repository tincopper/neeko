// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  canonicalFsPath,
  fileRefFromLspUri,
  fileRefFromTabPath,
  isJdtRef,
  fileUriOfPath,
  lspUriOf,
  sameIdentity,
  pathsContainFile,
  relativeToRoot,
  relativeToRootOrNull,
  rewriteFilePath,
  sameFile,
  sameFileAt,
  sourceIdentityOf,
  tabIdentityOf,
  type FileRef,
} from '../fileRef';

/** 从 LSP uri 取 jdt ref（测试断言用；非 jdt uri 直接失败）。 */
function jdtRef(uri: string): Extract<FileRef, { kind: 'jdt' }> {
  const ref = fileRefFromLspUri(uri);
  if (!ref || ref.kind !== 'jdt') throw new Error(`not a jdt uri: ${uri}`);
  return ref;
}

describe('canonicalFsPath — 边界归一（lexical only）', () => {
  it('相对路径拼项目根（root 去尾斜杠）', () => {
    expect(canonicalFsPath('/repo', 'src/a.ts')).toBe('/repo/src/a.ts');
    expect(canonicalFsPath('/repo/', 'src/a.ts')).toBe('/repo/src/a.ts');
    expect(canonicalFsPath('/repo//', 'src/a.ts')).toBe('/repo/src/a.ts');
  });

  it('绝对路径不拼 root（仅做斜杠/尾斜杠归一）', () => {
    expect(canonicalFsPath('/repo', '/abs/a.ts')).toBe('/abs/a.ts');
    expect(canonicalFsPath('/repo', '/abs/a/')).toBe('/abs/a');
    expect(canonicalFsPath('/repo', '/abs//a')).toBe('/abs/a');
  });

  it('反斜杠统一为斜杠（Windows 输入）', () => {
    expect(canonicalFsPath('/repo', 'src\\a.ts')).toBe('/repo/src/a.ts');
    expect(canonicalFsPath('C:\\repo', 'src\\a.ts')).toBe('C:/repo/src/a.ts');
    expect(canonicalFsPath('C:\\repo', 'C:\\other\\a.ts')).toBe('C:/other/a.ts');
  });

  it('盘符开头视为绝对路径，不拼 root', () => {
    expect(canonicalFsPath('/repo', 'C:/other/a.ts')).toBe('C:/other/a.ts');
    expect(canonicalFsPath('C:\\repo', 'c:/other/a.ts')).toBe('c:/other/a.ts');
  });

  it('消除连续斜杠与尾斜杠', () => {
    expect(canonicalFsPath('/repo', 'src//a.ts')).toBe('/repo/src/a.ts');
    expect(canonicalFsPath('/repo', 'src/a/')).toBe('/repo/src/a');
  });

  it('UNC //host 前缀保留（host 不静默丢弃，与 file:// uri 解析自洽）', () => {
    expect(canonicalFsPath('//server/share', 'src/a.ts')).toBe('//server/share/src/a.ts');
    expect(canonicalFsPath('/repo', '//server/share/src/a.ts')).toBe('//server/share/src/a.ts');
    expect(canonicalFsPath('/repo', '\\\\server\\share\\src\\a.ts')).toBe(
      '//server/share/src/a.ts',
    );
  });

  it('不解析 ..（lexical only，后端读取前 canonicalize 兜底）', () => {
    expect(canonicalFsPath('/repo', 'a/../b.ts')).toBe('/repo/a/../b.ts');
  });

  it('空路径回落到归一后的 root', () => {
    expect(canonicalFsPath('/repo', '')).toBe('/repo');
  });
});

describe('fileRefFromLspUri — file:// 边界（new URL + 逐段 decode）', () => {
  it('标准 file uri → fs ref', () => {
    expect(fileRefFromLspUri('file:///repo/src/a.ts')).toEqual({
      kind: 'fs',
      path: '/repo/src/a.ts',
    });
  });

  it('pathname 逐段 decodeURIComponent（%20 空格）', () => {
    expect(fileRefFromLspUri('file:///repo/my%20file.ts')).toEqual({
      kind: 'fs',
      path: '/repo/my file.ts',
    });
  });

  it('Windows 盘符：host 空 + pathname /C:/ 前缀去前导斜杠', () => {
    expect(fileRefFromLspUri('file:///C:/repo/a.ts')).toEqual({
      kind: 'fs',
      path: 'C:/repo/a.ts',
    });
  });

  it('非 file/jdt scheme → null', () => {
    expect(fileRefFromLspUri('untitled:foo')).toBeNull();
    expect(fileRefFromLspUri('https://example.com/a.ts')).toBeNull();
    expect(fileRefFromLspUri('')).toBeNull();
  });

  it('非法百分号转义 → null（不抛 URIError，边界输入不得炸调用方）', () => {
    // `decodeURIComponent('%E0%A4%A')` 抛 URIError；真机某些客户端会发出未编码的裸 `%`。
    expect(fileRefFromLspUri('file:///repo/bad%E0%A4%A.ts')).toBeNull();
  });
});

describe('fileRefFromLspUri — jdt:// 文法解析（模块内唯一正则）', () => {
  it('contents uri 三段结构化（包点转斜杠），query 忽略', () => {
    expect(jdtRef('jdt://contents/java.base/java.io/PrintStream.java?=jdtprobe_x/...')).toEqual({
      kind: 'jdt',
      module: 'java.base',
      classPath: 'java/io',
      fileName: 'PrintStream.java',
    });
    expect(jdtRef('jdt://contents/java.base/java.lang/System.class?=p1/=src/Main.java')).toEqual({
      kind: 'jdt',
      module: 'java.base',
      classPath: 'java/lang',
      fileName: 'System.java',
    });
  });

  it('扩展名归一为 .java：.class（反编译）与 .java（带源码）是同一类的两种载体', () => {
    expect(fileRefFromLspUri('jdt://contents/java.base/java.lang/System.class')).toEqual(
      fileRefFromLspUri('jdt://contents/java.base/java.lang/System.java'),
    );
  });

  it('多段包路径逐段转斜杠', () => {
    expect(jdtRef('jdt://contents/m/a.b/C.java')).toEqual({
      kind: 'jdt',
      module: 'm',
      classPath: 'a/b',
      fileName: 'C.java',
    });
  });

  it('无包段：contents/<module>/<Name>.<ext>', () => {
    expect(jdtRef('jdt://contents/java.base/Foo.class')).toEqual({
      kind: 'jdt',
      module: 'java.base',
      classPath: '',
      fileName: 'Foo.java',
    });
  });

  it('非 contents / 结构不完整 → null', () => {
    expect(fileRefFromLspUri('jdt://contents')).toBeNull();
    expect(fileRefFromLspUri('jdt://contents/java.base')).toBeNull();
    expect(fileRefFromLspUri('jdt://contents/java.base/System')).toBeNull();
    // 单斜杠是展示路径形态，不是 LSP uri
    expect(fileRefFromLspUri('jdt:/contents/java.base/System.class')).toBeNull();
  });
});

describe('tabIdentityOf — tab 身份字符串（与旧 jdtClassDisplayPath 输出逐字一致）', () => {
  it('jdt → jdt:/<module>/<classPath>/<fileName>', () => {
    expect(tabIdentityOf(jdtRef('jdt://contents/java.base/java.io/PrintStream.java?=q'))).toBe(
      'jdt:/java.base/java/io/PrintStream.java',
    );
  });

  it('.class 源归一到 .java 身份（格式锁）', () => {
    expect(tabIdentityOf(jdtRef('jdt://contents/java.base/java.lang/System.class?=p1'))).toBe(
      'jdt:/java.base/java/lang/System.java',
    );
  });

  it('无包段不留双斜杠', () => {
    expect(tabIdentityOf(jdtRef('jdt://contents/java.base/Foo.class'))).toBe(
      'jdt:/java.base/Foo.java',
    );
  });

  it('fs → path 原样', () => {
    expect(tabIdentityOf(fileRefFromTabPath('/repo', 'src/a.ts'))).toBe('/repo/src/a.ts');
    expect(tabIdentityOf(fileRefFromTabPath('/repo', '/abs/a.ts'))).toBe('/abs/a.ts');
  });
});

describe('sourceIdentityOf — 源码身份唯一入口（fs 拼根、jdt 绝不拼根）', () => {
  it('fs：与 canonicalFsPath 等价（相对拼根、绝对原样）', () => {
    expect(sourceIdentityOf('/repo', 'src/a.ts')).toBe('/repo/src/a.ts');
    expect(sourceIdentityOf('/repo', '/abs/a.ts')).toBe('/abs/a.ts');
    expect(sourceIdentityOf('/repo', 'src/a.ts')).toBe(canonicalFsPath('/repo', 'src/a.ts'));
  });

  it('jdt：展示路径原样保留，不得拼上项目根', () => {
    const display = 'jdt:/java.base/java/io/PrintStream.java';
    expect(sourceIdentityOf('/repo', display)).toBe(display);
    // 回归锁：canonicalFsPath 会拼根成 `<root>/jdt:/…`，adapter 侧就再也取不到
    // module/pkg 段（断点退化为默认包类名 → 永远 verified:false）。
    expect(canonicalFsPath('/repo', display)).toBe(`/repo/${display}`);
    expect(sourceIdentityOf('/repo', display)).not.toContain('/repo/jdt:');
  });

  it('jdt：反解析再规范化（.class 源 / 无包段都能收敛成同一身份）', () => {
    expect(sourceIdentityOf('/repo', 'jdt:/java.base/java.lang/System.class')).toBe(
      'jdt:/java.base/java/lang/System.java',
    );
    expect(sourceIdentityOf('/repo', 'jdt:/java.base/Foo.java')).toBe('jdt:/java.base/Foo.java');
  });

  it('jdt：跨 root 稳定（虚拟身份与项目根无关）', () => {
    const display = 'jdt:/java.base/java/lang/System.java';
    expect(sourceIdentityOf('/repo-a', display)).toBe(sourceIdentityOf('/repo-b', display));
  });
});

describe('sourceIdentityOf — JDK 缓存路径归一为 jdt 身份（同一份源码一种身份）', () => {
  const CACHE =
    '/Users/u/.neeko/java-src-cache/jdk-src-21.0.12.1/java.base/java/io/PrintStream.java';
  const JDT = 'jdt:/java.base/java/io/PrintStream.java';

  it('jdk-src 布局（保留模块段）→ jdt:/<module>/<pkg…>/<Name>.java', () => {
    expect(sourceIdentityOf('/repo', CACHE)).toBe(JDT);
  });

  it('Windows 分隔符同样成立', () => {
    expect(
      sourceIdentityOf(
        '/repo',
        'C:\\Users\\u\\.neeko\\java-src-cache\\jdk-src-21\\java.base\\java\\io\\PrintStream.java',
      ),
    ).toBe(JDT);
  });

  it('依赖 jar 缓存（无模块段）→ canonical 路径身份（不复用 jdt，不影响正确性）', () => {
    const jarCache = '/h/.neeko/java-src-cache/junit-4.13.2/org/junit/Assert.java';
    expect(sourceIdentityOf('/repo', jarCache)).toBe(jarCache);
  });

  it('默认包 JDK 类（模块下直接是文件）→ canonical 路径身份', () => {
    const p = '/h/.neeko/java-src-cache/jdk-src-21/Foo.java';
    expect(sourceIdentityOf('/repo', p)).toBe(p);
  });

  it('非缓存路径：fs 拼根、jdt 原样', () => {
    expect(sourceIdentityOf('/repo', 'src/a.ts')).toBe('/repo/src/a.ts');
    expect(sourceIdentityOf('/repo', '/repo/src/a.ts')).toBe('/repo/src/a.ts');
    expect(sourceIdentityOf('/repo', JDT)).toBe(JDT);
  });

  it('幂等：归一结果再归一不变（tab 身份即规范身份）', () => {
    const once = sourceIdentityOf('/repo', CACHE);
    expect(sourceIdentityOf('/repo', once)).toBe(once);
  });
});

describe("sourceIdentityOf — 栈帧的 jdt uri 归一为同一 jdt 身份（B' 现场回归）", () => {
  const CACHE =
    '/Users/u/.neeko/java-src-cache/jdk-src-21.0.12.1/java.base/java/io/PrintStream.java';
  const JDT = 'jdt:/java.base/java/io/PrintStream.java';
  /** 真机实测形态：jdtls 内 java-debug 对 JDK / 依赖类返回的 `Source.path`。 */
  const FRAME_URI =
    'jdt://contents/java.base/java.io/PrintStream.class?=api/%5C/opt%5C/homebrew%5C/Cellar%5C/' +
    'openjdk%5C@21%5C/21.0.12.1%5C/libexec%5C/openjdk.jdk%5C/Contents%5C/Home%5C/lib%5C/' +
    'jrt-fs.jar%60java.base=/javadoc_location=/https:%5C/%5C/docs.oracle.com%5C/en%5C/java%5C/' +
    'javase%5C/21%5C/docs%5C/api%5C/=/=/maven.pomderived=/true=/%3Cjava.io(PrintStream.class';

  it('uri 与缓存路径收敛到**同一个**身份（否则 tab 分裂、断点 key 两套）', () => {
    expect(sourceIdentityOf('/repo', FRAME_URI)).toBe(JDT);
    expect(sourceIdentityOf('/repo', FRAME_URI)).toBe(sourceIdentityOf('/repo', CACHE));
  });

  it('uri 不被当成相对路径拼项目根（曾经的现场错误）', () => {
    expect(sourceIdentityOf('/repo', FRAME_URI)).not.toContain('/repo/jdt:');
  });

  it('fileRefFromTabPath 直接解析 uri（identity / loadPath 同源）', () => {
    expect(fileRefFromTabPath('/repo', FRAME_URI)).toEqual({
      kind: 'jdt',
      module: 'java.base',
      classPath: 'java/io',
      fileName: 'PrintStream.java',
    });
  });
});

describe('fileRefFromTabPath — tab path 反解析', () => {
  it('空串/相对路径 → fs canonical', () => {
    expect(fileRefFromTabPath('/repo', '')).toEqual({ kind: 'fs', path: '/repo' });
    expect(fileRefFromTabPath('/repo', 'src/a.ts')).toEqual({
      kind: 'fs',
      path: '/repo/src/a.ts',
    });
    expect(fileRefFromTabPath('/repo', '/repo/src/a.ts')).toEqual({
      kind: 'fs',
      path: '/repo/src/a.ts',
    });
  });

  it('jdt 展示路径 → jdt ref，tabIdentityOf 幂等（round-trip）', () => {
    const display = 'jdt:/java.base/java/lang/System.java';
    const ref = fileRefFromTabPath('/repo', display);
    expect(ref).toEqual({
      kind: 'jdt',
      module: 'java.base',
      classPath: 'java/lang',
      fileName: 'System.java',
    });
    expect(tabIdentityOf(ref)).toBe(display);
  });
});

describe('sameFile — 身份相等只在 FileRef 形态上比较', () => {
  it('fs/fs 比 path；相对与绝对归一后相等', () => {
    expect(
      sameFile(fileRefFromTabPath('/repo', 'src/a.ts'), fileRefFromTabPath('/repo', 'src/a.ts')),
    ).toBe(true);
    expect(
      sameFile(fileRefFromTabPath('/repo', 'src/a.ts'), fileRefFromTabPath('/repo', 'src/b.ts')),
    ).toBe(false);
    expect(
      sameFile(
        fileRefFromTabPath('/repo', 'src/a.ts'),
        fileRefFromTabPath('/repo', '/repo/src/a.ts'),
      ),
    ).toBe(true);
  });

  it('jdt/jdt 比 module+classPath+fileName', () => {
    const a = fileRefFromTabPath('/repo', 'jdt:/java.base/java/lang/System.java');
    const b = fileRefFromTabPath('/repo', 'jdt:/java.base/java/lang/System.java');
    const c = fileRefFromTabPath('/repo', 'jdt:/java.base/java/lang/List.java');
    const d = fileRefFromTabPath('/repo', 'jdt:/java.compiler/javax/lang/System.java');
    expect(sameFile(a, b)).toBe(true);
    expect(sameFile(a, c)).toBe(false);
    expect(sameFile(a, d)).toBe(false);
  });

  it('跨 kind 恒 false', () => {
    expect(
      sameFile(
        fileRefFromLspUri('file:///repo/src/a.ts'),
        fileRefFromLspUri('jdt://contents/java.base/java.io/PrintStream.java'),
      ),
    ).toBe(false);
  });

  it('jdt uri 与 jdt 展示路径收敛为同一身份（canonical 化核心收益）', () => {
    const fromUri = fileRefFromLspUri('jdt://contents/java.base/java.lang/System.class?=p1');
    const fromTab = fileRefFromTabPath('/repo', 'jdt:/java.base/java/lang/System.java');
    expect(fromUri).not.toBeNull();
    expect(sameFile(fromUri!, fromTab)).toBe(true);
  });

  it('UNC：file:// host 形态 uri 与 tab 路径（正/反斜杠）收敛为同一身份', () => {
    const fromUri = fileRefFromLspUri('file://server/share/src/a.ts');
    expect(fromUri).toEqual({ kind: 'fs', path: '//server/share/src/a.ts' });
    expect(sameFile(fromUri!, fileRefFromTabPath('/repo', '//server/share/src/a.ts'))).toBe(true);
    expect(sameFile(fromUri!, fileRefFromTabPath('/repo', '\\\\server\\share\\src\\a.ts'))).toBe(
      true,
    );
  });
});

describe('relativeToRoot — 展示用剥根（canonicalFsPath 拼根的逆，非身份比较）', () => {
  it('root 下绝对路径 → 相对路径', () => {
    expect(relativeToRoot('/repo', '/repo/src/a.ts')).toBe('src/a.ts');
  });

  it('不在 root 下 → 原样', () => {
    expect(relativeToRoot('/repo', '/other/a.ts')).toBe('/other/a.ts');
  });

  it('相对路径 → 原样', () => {
    expect(relativeToRoot('/repo', 'src/a.ts')).toBe('src/a.ts');
  });

  it('空 root → 原样', () => {
    expect(relativeToRoot('', '/repo/a.ts')).toBe('/repo/a.ts');
  });

  it('反斜杠统一后剥根', () => {
    expect(relativeToRoot('/repo', '\\repo\\src\\a.ts')).toBe('src/a.ts');
  });

  it('前缀必须整段匹配（/repoX 不误剥）', () => {
    expect(relativeToRoot('/repo', '/repoX/a.ts')).toBe('/repoX/a.ts');
  });

  it('jdt 展示路径不受影响（非 fs 路径）', () => {
    expect(relativeToRoot('/repo', 'jdt:/java.base/java/lang/System.java')).toBe(
      'jdt:/java.base/java/lang/System.java',
    );
  });

  it('与 canonicalFsPath 互逆（root 下绝对路径）', () => {
    expect(canonicalFsPath('/repo', relativeToRoot('/repo', '/repo/src/a.ts'))).toBe(
      '/repo/src/a.ts',
    );
  });
});

describe('relativeToRootOrNull — 安全剥根（不在根下 → null，IPC 下发门禁）', () => {
  it('root 下绝对路径 → 相对路径', () => {
    expect(relativeToRootOrNull('/repo', '/repo/src/a.ts')).toBe('src/a.ts');
  });

  it('不在 root 下 → null（不可下发）', () => {
    expect(relativeToRootOrNull('/repo', '/other/a.ts')).toBeNull();
  });

  it('空 root + 相对路径 → 原样', () => {
    expect(relativeToRootOrNull('', 'src/a.ts')).toBe('src/a.ts');
  });

  it('空 root + 绝对路径 → null（无法锚定）', () => {
    expect(relativeToRootOrNull('', '/repo/a.ts')).toBeNull();
  });

  it('空 root + 盘符绝对路径 → null', () => {
    expect(relativeToRootOrNull('', 'C:/repo/a.ts')).toBeNull();
  });

  it('反斜杠归一后剥根', () => {
    expect(relativeToRootOrNull('/repo', '\\repo\\src\\a.ts')).toBe('src/a.ts');
  });

  it('前缀必须整段匹配（/repoX 不误剥 → null）', () => {
    expect(relativeToRootOrNull('/repo', '/repoX/a.ts')).toBeNull();
  });
});

describe('fileUriOfPath — canonical 路径 → file:// uri（构造形态单点）', () => {
  it('POSIX 绝对路径：`file://` + `/…` 即三斜杠形态', () => {
    expect(fileUriOfPath('/repo/src/a.ts')).toBe('file:///repo/src/a.ts');
  });

  it('盘符形态补第三斜杠（`file://C:/…` 会把盘符当作 authority）', () => {
    expect(fileUriOfPath('C:/ws/src/a.ts')).toBe('file:///C:/ws/src/a.ts');
  });
});

describe('lspUriOf — LSP 文档 uri 推导', () => {
  it('fs → file://<path>', () => {
    expect(lspUriOf(fileRefFromTabPath('/repo', 'a.ts'))).toBe('file:///repo/a.ts');
  });

  /**
   * 盘符形态必须补第三个斜杠：canonical 形态是 `C:/…`（盘符开头、无前导斜杠），
   * 直接拼 `file://` 会得到 `file://C:/…` —— 按 RFC 3986 的 authority 语义，`C:` 被当作 host，
   * 服务端看到的路径退化为 `/…`（`languageMap.toFileUri` 对同一输入给的是 `file:///C:/…`）。
   */
  it('盘符形态补第三斜杠（否则盘符被当作 authority）', () => {
    expect(lspUriOf(fileRefFromTabPath('C:/ws', 'C:/ws/src/A.java'))).toBe(
      'file:///C:/ws/src/A.java',
    );
  });

  it('相对路径先锚定项目根再构造（Windows 项目根，symbols.ts 的入参形态）', () => {
    expect(lspUriOf(fileRefFromTabPath('C:/ws', 'src/A.java'))).toBe('file:///C:/ws/src/A.java');
  });

  it('jdt 无 query → null（原始 uri 不可从 canonical 身份重建）', () => {
    expect(
      lspUriOf(fileRefFromTabPath('/repo', 'jdt:/java.base/java/lang/System.java')),
    ).toBeNull();
  });

  it('jdt 带 query → 重建 contents uri（classPath 反转回点分包）', () => {
    const ref = fileRefFromTabPath('/repo', 'jdt:/java.base/java/lang/System.java');
    expect(lspUriOf(ref, { jdtQuery: 'p1/x' })).toBe(
      'jdt://contents/java.base/java.lang/System.java?p1/x',
    );
  });
});

describe('isJdtRef', () => {
  it('按 kind 判定', () => {
    expect(isJdtRef(jdtRef('jdt://contents/java.base/Foo.class'))).toBe(true);
    expect(isJdtRef(fileRefFromTabPath('/repo', 'src/a.ts'))).toBe(false);
  });
});

describe('pathsContainFile — file-changed 消费侧的唯一判定入口', () => {
  const ROOT = '/repo';
  const ABS = '/repo/docs/main.html';

  it('事件给项目相对路径（正常形态）→ 命中', () => {
    expect(pathsContainFile(ROOT, ['docs/main.html'], ABS)).toBe(true);
    expect(pathsContainFile(ROOT, ['other.html', 'docs/main.html'], ABS)).toBe(true);
  });

  it('事件回退为绝对路径（strip_prefix 失败）→ 仍命中', () => {
    expect(pathsContainFile(ROOT, [ABS], ABS)).toBe(true);
  });

  it('两侧形态不齐（重复/尾斜杠、反斜杠）→ 归一后仍命中', () => {
    expect(pathsContainFile(ROOT, ['docs//main.html'], ABS)).toBe(true);
    expect(pathsContainFile(`${ROOT}/`, ['docs/main.html'], ABS)).toBe(true);
    expect(pathsContainFile(ROOT, ['docs\\main.html'], ABS)).toBe(true);
    expect(pathsContainFile(ROOT, ['docs/main.html'], `${ABS}/`)).toBe(true);
  });

  it('别的文件 / 空列表 → 不命中', () => {
    expect(pathsContainFile(ROOT, ['docs/other.html'], ABS)).toBe(false);
    expect(pathsContainFile(ROOT, [], ABS)).toBe(false);
    // 仅同名的不同文件不得命中（旧的后缀匹配会误命中）
    expect(pathsContainFile(ROOT, ['/other/repo/docs/main.html'], ABS)).toBe(false);
  });
});

describe('rewriteFilePath — 文件资源地址迁移（Rename 的唯一路径重写规则）', () => {
  const ROOT = '/repo';
  const FILE_PLAN = { root: ROOT, oldPath: 'src/a.ts', newPath: 'src/b.ts', recursive: false };
  const DIR_PLAN = { root: ROOT, oldPath: 'src/old', newPath: 'src/new', recursive: true };

  it('单文件：精确命中 → 新路径；相邻路径与同目录其它文件不受影响', () => {
    expect(rewriteFilePath(FILE_PLAN, '/repo/src/a.ts')).toBe('/repo/src/b.ts');
    expect(rewriteFilePath(FILE_PLAN, '/repo/src/other.ts')).toBeNull();
    // 相邻前缀不得命中（`/repo/src/a.ts.bak` / `a.tsx` 是别的文件）
    expect(rewriteFilePath(FILE_PLAN, '/repo/src/a.ts.bak')).toBeNull();
    expect(rewriteFilePath(FILE_PLAN, '/repo/src/a.tsx')).toBeNull();
  });

  it('recursive:false 时目录语义不生效（不命中后代）', () => {
    const asFile = { root: ROOT, oldPath: 'src/old', newPath: 'src/new', recursive: false };
    expect(rewriteFilePath(asFile, '/repo/src/old/x.ts')).toBeNull();
    expect(rewriteFilePath(asFile, '/repo/src/old')).toBe('/repo/src/new');
  });

  it('目录递归：后代按相对后缀迁移，目录自身同样迁移', () => {
    expect(rewriteFilePath(DIR_PLAN, '/repo/src/old/x.ts')).toBe('/repo/src/new/x.ts');
    expect(rewriteFilePath(DIR_PLAN, '/repo/src/old/deep/x.ts')).toBe('/repo/src/new/deep/x.ts');
    expect(rewriteFilePath(DIR_PLAN, '/repo/src/old')).toBe('/repo/src/new');
  });

  it('目录递归：相邻前缀不误命中（段边界，而非裸 startsWith）', () => {
    expect(rewriteFilePath(DIR_PLAN, '/repo/src/older/x.ts')).toBeNull();
    expect(rewriteFilePath(DIR_PLAN, '/repo/src/old-x/x.ts')).toBeNull();
    expect(rewriteFilePath(DIR_PLAN, '/other/src/old/x.ts')).toBeNull();
  });

  it('workspace 根目录改名：命中全部后代，兄弟目录同前缀不命中', () => {
    const rootPlan = { root: ROOT, oldPath: ROOT, newPath: '/repo-renamed', recursive: true };
    expect(rewriteFilePath(rootPlan, '/repo/src/a.ts')).toBe('/repo-renamed/src/a.ts');
    expect(rewriteFilePath(rootPlan, '/repo-other/a.ts')).toBeNull();
  });

  it('形态保持：相对进相对出、绝对进绝对出', () => {
    expect(rewriteFilePath(FILE_PLAN, 'src/a.ts')).toBe('src/b.ts');
    expect(rewriteFilePath(FILE_PLAN, '/repo/src/a.ts')).toBe('/repo/src/b.ts');
    expect(rewriteFilePath(DIR_PLAN, 'src/old/x.ts')).toBe('src/new/x.ts');
  });

  it('反斜杠与 Windows 盘符形态：归一后仍命中（输出 canonical 正斜杠）', () => {
    const winPlan = {
      root: 'C:\\repo',
      oldPath: 'src\\a.ts',
      newPath: 'src\\b.ts',
      recursive: false,
    };
    expect(rewriteFilePath(winPlan, 'C:\\repo\\src\\a.ts')).toBe('C:/repo/src/b.ts');
    expect(rewriteFilePath(winPlan, 'src\\a.ts')).toBe('src/b.ts');
    expect(rewriteFilePath(winPlan, 'C:/repo/src/a.ts')).toBe('C:/repo/src/b.ts');
    expect(rewriteFilePath(winPlan, 'C:/repo/src/a2.ts')).toBeNull();
  });

  it('虚拟 FileRef（jdt: / dap-source:）不参与文件树 Rename → null', () => {
    const jdt = 'jdt:/java.base/java/lang/System.java';
    expect(
      rewriteFilePath({ root: ROOT, oldPath: jdt, newPath: 'jdt:/x', recursive: false }, jdt),
    ).toBeNull();
    const virtual = 'dap-source:/42/Foo.java';
    expect(
      rewriteFilePath(
        { root: ROOT, oldPath: virtual, newPath: 'dap-source:/42/Bar.java', recursive: false },
        virtual,
      ),
    ).toBeNull();
  });

  it('空路径 / 空基准根无法判定 → null', () => {
    expect(rewriteFilePath(FILE_PLAN, '')).toBeNull();
    expect(
      rewriteFilePath({ root: '', oldPath: '', newPath: 'x', recursive: true }, 'a.ts'),
    ).toBeNull();
  });

  it('空地址（untitled）只在空 oldPath 的首次赋址计划下命中（输出 canonical 绝对形态）', () => {
    // Save As：untitled tab 尚无资源地址（`filePath === ''`），计划也是「空 → 新地址」。
    expect(
      rewriteFilePath({ root: ROOT, oldPath: '', newPath: 'notes/x.ts', recursive: false }, ''),
    ).toBe('/repo/notes/x.ts');
    // 任何带旧路径的 Rename（文件 / 目录 / 根目录）都不得把未命名 tab 一起搬走。
    expect(rewriteFilePath(FILE_PLAN, '')).toBeNull();
    expect(rewriteFilePath(DIR_PLAN, '')).toBeNull();
    expect(
      rewriteFilePath({ root: ROOT, oldPath: ROOT, newPath: '/repo2', recursive: true }, ''),
    ).toBeNull();
  });
});

describe('sameIdentity — 两个源身份字符串是否同一文件', () => {
  it('形态差异（重复/尾斜杠、反斜杠）归一后相等', () => {
    expect(sameIdentity('/repo//a.go', '/repo/a.go')).toBe(true);
    expect(sameIdentity('/repo/a.go/', '/repo/a.go')).toBe(true);
    expect(sameIdentity('C:\\repo\\a.go', 'C:/repo/a.go')).toBe(true);
  });

  it('jdt 展示路径与适配器 uri 收敛为同一身份', () => {
    expect(
      sameIdentity(
        'jdt:/java.base/java/io/PrintStream.java',
        'jdt:/java.base/java/io/PrintStream.java',
      ),
    ).toBe(true);
  });

  it('不同文件 / 空值 → 不相等', () => {
    expect(sameIdentity('/a/x.go', '/b/x.go')).toBe(false);
    expect(sameIdentity('', '/repo/a.go')).toBe(false);
    expect(sameIdentity('/repo/a.go', '')).toBe(false);
  });

  it('不做相对/绝对混比与 basename 猜测（那属边界解析）', () => {
    expect(sameIdentity('/repo/a.go', 'a.go')).toBe(false);
    expect(sameIdentity('/repo/a.go', 'src/a.go')).toBe(false);
  });
});

/**
 * 适配器虚拟源码身份（`dap-source:/<reference>/<name>`）。
 *
 * 它是**身份**，不是文件路径 —— 却曾缺席身份文法：`fileRefFromTabPath` 只认 `jdt:`，
 * 于是被当相对路径拼上项目根（`/repo/dap-source:/42/Foo.java`），导致身份构造点**不幂等**、
 * 伪路径被写成断点 key 下发给后端，且任何新消费者用 `absFilePath` 比身份都静默不命中。
 */
describe('虚拟源码身份（dap-source:）—— 必须闭合成 FileRef 文法', () => {
  const ROOT = '/repo';
  const V = 'dap-source:/42/Foo.java';

  it('sourceIdentityOf 幂等：虚拟身份不再被拼上项目根', () => {
    expect(sourceIdentityOf(ROOT, V)).toBe(V);
    expect(sourceIdentityOf('', V)).toBe(V);
  });

  it('fileRefFromTabPath ↔ tabIdentityOf 互逆', () => {
    expect(tabIdentityOf(fileRefFromTabPath(ROOT, V))).toBe(V);
  });

  it('lspUriOf → null（虚拟源码没有 LSP 文档；与「jdt 无 query」同先例）', () => {
    expect(lspUriOf(fileRefFromTabPath(ROOT, V))).toBeNull();
  });

  it('比较单位是 (reference, name) 而非文本：name 归一后收敛', () => {
    expect(sameFile(fileRefFromTabPath(ROOT, V), fileRefFromTabPath(ROOT, V))).toBe(true);
    // 与构造点 virtualSourceIdentity 的同一条 name 归一（trim + 空回退）
    expect(
      sameFile(fileRefFromTabPath(ROOT, V), fileRefFromTabPath(ROOT, 'dap-source:/42/ Foo.java ')),
    ).toBe(true);
    expect(sameFile(fileRefFromTabPath(ROOT, V), fileRefFromTabPath(ROOT, 'dap-source:/42/'))).toBe(
      false,
    );
  });

  it('reference / name 不同 → 不同身份；与 fs 恒不同', () => {
    expect(
      sameFile(fileRefFromTabPath(ROOT, V), fileRefFromTabPath(ROOT, 'dap-source:/43/Foo.java')),
    ).toBe(false);
    expect(
      sameFile(fileRefFromTabPath(ROOT, V), fileRefFromTabPath(ROOT, 'dap-source:/42/Bar.java')),
    ).toBe(false);
    expect(
      sameFile(fileRefFromTabPath(ROOT, V), fileRefFromTabPath(ROOT, `${ROOT}/Foo.java`)),
    ).toBe(false);
  });

  it('sameIdentity 对虚拟身份同样成立（不拼根、不做别名匹配）', () => {
    expect(sameIdentity(V, V)).toBe(true);
    expect(sameIdentity(V, `${ROOT}/dap-source:/42/Foo.java`)).toBe(false);
    expect(sameIdentity(V, 'dap-source:/42/Bar.java')).toBe(false);
  });

  it('不合文法的 dap-source: 也**绝不拼根**（保持全函数与幂等）', () => {
    // 引用号非数字 / 只有前缀 / 空引用段 —— 都不得被当相对路径拼上项目根。
    for (const bad of ['dap-source:/abc/x.java', 'dap-source:/', 'dap-source://x.java']) {
      expect(sourceIdentityOf(ROOT, bad)).toBe(bad);
      expect(tabIdentityOf(fileRefFromTabPath(ROOT, bad))).toBe(bad);
    }
  });

  it('缺名字段 → 回退为 source（与构造点同一条归一）', () => {
    expect(sourceIdentityOf(ROOT, 'dap-source:/42')).toBe('dap-source:/42/source');
    expect(sameIdentity('dap-source:/42', 'dap-source:/42/source')).toBe(true);
  });

  it('sameFileAt 与 sameIdentity 同一实现（空值早退一致）', () => {
    expect(sameFileAt(ROOT, '', '/repo/a.ts')).toBe(false);
    expect(sameFileAt(ROOT, '/repo/a.ts', '')).toBe(false);
    expect(sameFileAt(ROOT, 'src/a.ts', '/repo/src/a.ts')).toBe(true);
  });
});
