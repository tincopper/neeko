import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

function run(cmd, ignoreError = false) {
  console.log(`> ${cmd}`);
  try {
    execSync(cmd, { cwd: ROOT, stdio: "inherit" });
  } catch (e) {
    if (!ignoreError) throw e;
  }
}

function exit(msg) {
  console.error(`\n❌ ${msg}`);
  process.exit(1);
}

const raw = process.argv[2];
if (!raw) {
  exit("Usage: pnpm release <version>\n  e.g. pnpm release 1.0.4");
}

const version = raw.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+/.test(version)) {
  exit(`Invalid version: ${version}`);
}

const tag = `v${version}`;
console.log(`\nReleasing ${tag}\n`);

try {
  // Update tauri.conf.json
  const tauriConfPath = resolve(ROOT, "src-tauri/tauri.conf.json");
  const tauriConf = readFileSync(tauriConfPath, "utf-8");
  writeFileSync(
    tauriConfPath,
    tauriConf.replace(/"version":\s*"[^"]*"/, `"version": "${version}"`),
  );
  console.log(`✓ Updated src-tauri/tauri.conf.json → ${version}`);

  // Update Cargo.toml (first `version = "..."` line only)
  const cargoPath = resolve(ROOT, "src-tauri/Cargo.toml");
  const cargo = readFileSync(cargoPath, "utf-8");
  let replaced = false;
  const cargoUpdated = cargo.replace(/^version\s*=\s*"[^"]*"/m, (match) => {
    if (!replaced) {
      replaced = true;
      return `version = "${version}"`;
    }
    return match;
  });
  writeFileSync(cargoPath, cargoUpdated);
  console.log(`✓ Updated src-tauri/Cargo.toml → ${version}`);

  // Cargo.lock 里 workspace 包的版本由 cargo 维护，改 Cargo.toml 不会连带它。
  // 必须在这里主动刷一次：否则它会等到 pre-commit 的 cargo clippy 才被改写，而那一刻
  // 已经在 `git add .` 之后 —— 锁文件于是永远落在发布提交之外（1.0.14 实测漏提交）。
  // `cargo metadata --offline` 只重新解析 manifest：不编译、不联网，约 1s。
  execSync(
    "cargo metadata --offline --format-version 1 --manifest-path src-tauri/Cargo.toml",
    { cwd: ROOT, stdio: "ignore" },
  );
  console.log(`✓ Refreshed src-tauri/Cargo.lock → ${version}`);

  // Update package.json
  const pkgPath = resolve(ROOT, "package.json");
  const pkg = readFileSync(pkgPath, "utf-8");
  writeFileSync(
    pkgPath,
    pkg.replace(/"version":\s*"[^"]*"/, `"version": "${version}"`),
  );
  console.log(`✓ Updated package.json → ${version}`);

  // Generate CHANGELOG.md via git-cliff
  try {
    execSync("git-cliff --version", { cwd: ROOT, stdio: "ignore" });
  } catch {
    console.log("⚠ git-cliff not found, installing...");
    run("cargo install git-cliff");
  }
  run(`git-cliff --output CHANGELOG.md --tag ${tag}`);
  console.log("✓ Generated CHANGELOG.md");

  // macOS bundle 签名（可选步骤，仅本地有证书时执行）。
  //
  // 为什么不在 tauri.conf.json 里写死身份：Tauri 的 signingIdentity 只接受字面字符串，
  // 写死会让没有该证书的机器（CI / 新开发机）在 tauri build 直接失败。故统一在这里
  // 按环境变量决定 —— 未设置就跳过（发布流程不因缺证书而中断），设置了才签。
  // 签名的必要性见 scripts/macos-sign.sh 头注释（UN 授权按 bundle id 归集但校验代码身份，
  // 身份漂移会让系统通知静默失效且不再弹授权框）。
  if (process.platform === "darwin") {
    if (process.env.NEEKO_CODESIGN_IDENTITY) {
      try {
        run("scripts/macos-sign.sh");
        console.log("✓ Signed macOS bundle");
      } catch {
        // 签名失败不阻断发布：产物未签名仍可本地运行，只是系统通知会受身份漂移影响。
        // 明确 warn 而非静默跳过 —— 静默正是本环节要消灭的故障形态。
        console.warn(
          "⚠ macOS 签名失败（NEEKO_CODESIGN_IDENTITY 已设置但签名未成功）；" +
            "产物未签名，系统通知可能因身份漂移失效。详见 scripts/macos-sign.sh",
        );
      }
    } else {
      console.log(
        "⚠ 跳过 macOS 签名：未设置 NEEKO_CODESIGN_IDENTITY。" +
          "需要系统通知稳定时请先建自签名证书（见 scripts/macos-sign.sh 头注释）",
      );
    }
  }

  // Git commit + tag
  run("git add .");
  run(`git commit -m "chore: release ${tag}"`);

  // 提交后工作树必须干净：hook 里的 cargo / fmt 会在 `git add` **之后**改写文件，
  // 于是有改动没进发布提交（1.0.14 的 Cargo.lock 就是这么漏的）。必须在打 tag 之前拦下
  // —— tag 一旦推送，CI 就按那个提交出包了。
  const leftover = execSync("git status --porcelain", { cwd: ROOT, encoding: "utf-8" }).trim();
  if (leftover) {
    exit(
      `发布提交后工作树仍不干净 —— 这些改动没有进入 ${tag}：\n${leftover}\n` +
        `把它们并入发布提交后重试：\n` +
        `  git add <file> && git commit --amend --no-edit && git tag -f ${tag}`,
    );
  }

  run(`git tag ${tag}`);

  console.log(`\n✅ Released ${tag}`);
  console.log(`\nNext steps:`);
  console.log(`  git push && git push --tags`);
} catch (e) {
  console.error(`\n❌ Release failed: ${e.message || e}`);
  console.error(`\nNo changes were committed.`);
  process.exit(1);
}
