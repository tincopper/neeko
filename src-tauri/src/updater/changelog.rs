//! Release 正文解析与 changelog 聚合：纯同步函数，无 IO、无网络。
//!
//! Release 正文的二级标题文案是跨语言契约（与 `tools/release/release_notes.py` 同步）：
//! `## 新功能` / `## 改进` / `## 修复`（兼容英文 `## Features` / `## Improvements` / `## Fixes`）。

use super::types::{
    Changelog, ChangelogCategory, ChangelogEntry, ChangelogRelease, ChangelogSource, ReleaseInfo,
    RemoteRelease,
};

/// 单次 IPC 返回的版本数上限（红线 4：单次返回 ≤ 2MB）。
pub const MAX_CHANGELOG_RELEASES: usize = 40;
/// 单个版本的条目数上限（红线 4）。
pub const MAX_ENTRIES_PER_RELEASE: usize = 60;

type Version = (u64, u64, u64);

/// 版本号解析：去 `v` 前缀，最多三段数字（缺段补 0），忽略 `-pre` / `+build` 后缀。
///
/// 非法（空串、非数字、超过三段、空段）返回 `None`。
#[must_use]
pub fn parse_version(raw: &str) -> Option<Version> {
    let trimmed = raw.trim();
    let without_prefix = trimmed.strip_prefix('v').unwrap_or(trimmed);
    let core = without_prefix
        .split(['-', '+'])
        .next()
        .unwrap_or(without_prefix);
    let mut parts = [0u64; 3];
    for (count, segment) in core.split('.').enumerate() {
        if count == 3 {
            return None;
        }
        parts[count] = segment.parse::<u64>().ok()?;
    }
    Some((parts[0], parts[1], parts[2]))
}

/// 识别二级标题行并返回标题文本（`###` 与 `#` 不视为二级标题）。
fn h2_title(line: &str) -> Option<&str> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("##")?;
    if rest.starts_with('#') {
        return None;
    }
    if rest.chars().next().is_some_and(|ch| !ch.is_whitespace()) {
        return None;
    }
    Some(rest.trim().trim_end_matches('#').trim())
}

/// 把二级标题文本映射为类别；其它章节返回 `None`（跳过）。
fn category_for_title(title: &str) -> Option<ChangelogCategory> {
    if title == "新功能" || title.eq_ignore_ascii_case("features") {
        Some(ChangelogCategory::Feature)
    } else if title == "改进" || title.eq_ignore_ascii_case("improvements") {
        Some(ChangelogCategory::Improvement)
    } else if title == "修复" || title.eq_ignore_ascii_case("fixes") {
        Some(ChangelogCategory::Fix)
    } else {
        None
    }
}

/// 去掉 `-` / `*` bullet 前缀；非条目行返回 `None`。
fn strip_bullet(line: &str) -> Option<&str> {
    let rest = line.strip_prefix('-').or_else(|| line.strip_prefix('*'))?;
    if rest.chars().next().is_some_and(|ch| !ch.is_whitespace()) {
        return None;
    }
    let text = rest.trim();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// 把 Release 正文解析为分类条目（至多 [`MAX_ENTRIES_PER_RELEASE`] 条）。
///
/// 识别的二级标题：`## 新功能` / `## 改进` / `## 修复`（兼容英文别名）。
/// 其余章节（`## Installation`、GitHub 自动生成的 `## What's Changed` 等）全部跳过；
/// 条目行：`- xxx` / `* xxx`（去掉前缀并 trim），空行与其它行忽略。
#[must_use]
pub fn parse_release_notes(body: &str) -> Vec<ChangelogEntry> {
    let mut entries = Vec::new();
    let mut category: Option<ChangelogCategory> = None;
    for line in body.lines() {
        if let Some(title) = h2_title(line) {
            category = category_for_title(title);
            continue;
        }
        let Some(category) = category else { continue };
        let Some(text) = strip_bullet(line.trim()) else {
            continue;
        };
        if entries.len() >= MAX_ENTRIES_PER_RELEASE {
            break;
        }
        entries.push(ChangelogEntry {
            category,
            text: text.to_string(),
        });
    }
    entries
}

fn normalize_version(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed.strip_prefix('v').unwrap_or(trimmed).to_string()
}

struct Candidate {
    version: Version,
    release: ChangelogRelease,
    from_remote: bool,
}

/// 聚合 `(current, latest]` 区间内的 changelog。
///
/// 规则：本地 `release` 作为兜底合并（缺失版本或该版本无条目时用本地 notes 补）；
/// 过滤区间（含 `latest`、不含 `current`）；按版本号倒序并去重；截断到 `cap`；
/// `total_versions` 记录截断前的命中总数；`source` 标记远端是否实际命中。
#[must_use]
pub fn build_changelog(
    release: &ReleaseInfo,
    remote: Option<Vec<RemoteRelease>>,
    cap: usize,
) -> Changelog {
    let remote_available = remote.is_some();
    let mut candidates: Vec<Candidate> = Vec::new();

    if let Some(remote) = remote {
        for item in remote {
            let Some(version) = parse_version(&item.version) else {
                continue;
            };
            if candidates
                .iter()
                .any(|candidate| candidate.version == version)
            {
                continue;
            }
            candidates.push(Candidate {
                version,
                release: ChangelogRelease {
                    version: normalize_version(&item.version),
                    pub_date_unix: item.pub_date_unix,
                    entries: parse_release_notes(&item.notes),
                },
                from_remote: true,
            });
        }
    }

    // 本地最新发布信息作为兜底：版本缺失时补入；版本存在但条目为空时补条目。
    if let Some(local_version) = parse_version(&release.version) {
        let local_entries = || parse_release_notes(release.notes.as_deref().unwrap_or(""));
        if let Some(existing) = candidates
            .iter_mut()
            .find(|candidate| candidate.version == local_version)
        {
            if existing.release.entries.is_empty() {
                existing.release.entries = local_entries();
            }
        } else {
            candidates.push(Candidate {
                version: local_version,
                release: ChangelogRelease {
                    version: normalize_version(&release.version),
                    pub_date_unix: release.pub_date_unix,
                    entries: local_entries(),
                },
                from_remote: false,
            });
        }
    }

    let (Some(current), Some(latest)) = (
        parse_version(&release.current_version),
        parse_version(&release.version),
    ) else {
        return Changelog {
            current_version: release.current_version.clone(),
            latest_version: release.version.clone(),
            total_versions: 0,
            releases: Vec::new(),
            source: ChangelogSource::LatestNotes,
        };
    };

    let mut filtered: Vec<Candidate> = candidates
        .into_iter()
        .filter(|candidate| current < candidate.version && candidate.version <= latest)
        .collect();
    let remote_hit = filtered.iter().any(|candidate| candidate.from_remote);
    let total_versions = filtered.len();
    filtered.sort_by_key(|candidate| std::cmp::Reverse(candidate.version));
    let releases: Vec<ChangelogRelease> = filtered
        .into_iter()
        .take(cap)
        .map(|candidate| candidate.release)
        .collect();

    Changelog {
        current_version: release.current_version.clone(),
        latest_version: release.version.clone(),
        total_versions,
        releases,
        source: if remote_available && remote_hit {
            ChangelogSource::Releases
        } else {
            ChangelogSource::LatestNotes
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release_info(current: &str, latest: &str, notes: Option<&str>) -> ReleaseInfo {
        ReleaseInfo {
            version: latest.into(),
            current_version: current.into(),
            notes: notes.map(Into::into),
            pub_date_unix: Some(1_700_000_000),
            release_url: ReleaseInfo::release_url_for(latest),
        }
    }

    fn remote(version: &str, notes: &str) -> RemoteRelease {
        RemoteRelease {
            version: version.into(),
            pub_date_unix: Some(1_700_000_000),
            notes: notes.into(),
        }
    }

    #[test]
    fn parse_version_accepts_prefix_and_partial_segments() {
        assert_eq!(parse_version("1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_version("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_version("1.2"), Some((1, 2, 0)));
        assert_eq!(parse_version("1"), Some((1, 0, 0)));
        assert_eq!(parse_version("  v2.0.1  "), Some((2, 0, 1)));
    }

    #[test]
    fn parse_version_ignores_prerelease_and_build_suffixes() {
        assert_eq!(parse_version("1.2.3-beta.1"), Some((1, 2, 3)));
        assert_eq!(parse_version("v1.2.3+build.5"), Some((1, 2, 3)));
        assert_eq!(parse_version("1.2.3-rc.1+abc"), Some((1, 2, 3)));
    }

    #[test]
    fn parse_version_rejects_invalid_forms() {
        for raw in ["", "v", "abc", "1.2.3.4", "1..2", "1.2.x", "1.2.3 beta"] {
            assert_eq!(parse_version(raw), None, "must reject {raw:?}");
        }
    }

    #[test]
    fn parse_release_notes_reads_chinese_sections_and_bullets() {
        let body = "\
## 新功能
- add foo
* add bar

## 改进
- faster startup

## 修复
> not a bullet
- crash on launch
";
        let entries = parse_release_notes(body);
        assert_eq!(
            entries,
            vec![
                ChangelogEntry {
                    category: ChangelogCategory::Feature,
                    text: "add foo".into(),
                },
                ChangelogEntry {
                    category: ChangelogCategory::Feature,
                    text: "add bar".into(),
                },
                ChangelogEntry {
                    category: ChangelogCategory::Improvement,
                    text: "faster startup".into(),
                },
                ChangelogEntry {
                    category: ChangelogCategory::Fix,
                    text: "crash on launch".into(),
                },
            ]
        );
    }

    #[test]
    fn parse_release_notes_reads_english_aliases() {
        let body = "\
## Features
- new

## Improvements
- better

## Fixes
- fixed
";
        let entries = parse_release_notes(body);
        let categories: Vec<_> = entries.iter().map(|entry| entry.category).collect();
        assert_eq!(
            categories,
            vec![
                ChangelogCategory::Feature,
                ChangelogCategory::Improvement,
                ChangelogCategory::Fix,
            ]
        );
    }

    #[test]
    fn parse_release_notes_skips_installation_and_whats_changed() {
        let body = "\
- ignored before any heading

## 新功能
- real feature

## Installation
- download the dmg
Some installation text

## What's Changed
* autogenerated item

## 修复
* real fix
";
        let entries = parse_release_notes(body);
        assert_eq!(
            entries,
            vec![
                ChangelogEntry {
                    category: ChangelogCategory::Feature,
                    text: "real feature".into(),
                },
                ChangelogEntry {
                    category: ChangelogCategory::Fix,
                    text: "real fix".into(),
                },
            ]
        );
    }

    #[test]
    fn parse_release_notes_ignores_non_bullet_lines_and_keeps_category_across_subheadings() {
        let body = "\
## 修复
### Details
- fixed bug
not a bullet
- also fixed
";
        let entries = parse_release_notes(body);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].text, "fixed bug");
        assert_eq!(entries[1].text, "also fixed");
        assert!(entries
            .iter()
            .all(|entry| entry.category == ChangelogCategory::Fix));
    }

    #[test]
    fn parse_release_notes_caps_entries_per_release() {
        let mut body = String::from("## 修复\n");
        for index in 0..100 {
            body.push_str(&format!("- fix {index}\n"));
        }
        let entries = parse_release_notes(&body);
        assert_eq!(entries.len(), MAX_ENTRIES_PER_RELEASE);
        assert_eq!(entries[0].text, "fix 0");
        assert_eq!(
            entries[MAX_ENTRIES_PER_RELEASE - 1].text,
            format!("fix {}", MAX_ENTRIES_PER_RELEASE - 1)
        );
    }

    #[test]
    fn build_changelog_aggregates_range_descending_and_filters_out_of_range() {
        let release = release_info("1.0.10", "1.0.13", None);
        let remote = vec![
            remote("1.0.14", "## 新功能\n- too new"),
            remote("1.0.13", "## 新功能\n- newest"),
            remote("1.0.12", "## 改进\n- middle"),
            remote("1.0.11", "## 修复\n- oldest in range"),
            remote("1.0.10", "## 修复\n- equal current"),
            remote("1.0.9", "## 修复\n- below"),
            remote("not-a-version", "## 修复\n- invalid"),
        ];
        let changelog = build_changelog(&release, Some(remote), MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.current_version, "1.0.10");
        assert_eq!(changelog.latest_version, "1.0.13");
        assert_eq!(changelog.total_versions, 3);
        assert_eq!(changelog.source, ChangelogSource::Releases);
        let versions: Vec<_> = changelog
            .releases
            .iter()
            .map(|entry| entry.version.as_str())
            .collect();
        assert_eq!(versions, vec!["1.0.13", "1.0.12", "1.0.11"]);
        assert_eq!(changelog.releases[0].entries[0].text, "newest");
        assert_eq!(changelog.releases[1].entries[0].text, "middle");
        assert_eq!(changelog.releases[2].entries[0].text, "oldest in range");
    }

    #[test]
    fn build_changelog_dedups_same_version_keeping_first() {
        let release = release_info("1.0.12", "1.0.13", None);
        let remote = vec![
            remote("1.0.13", "## 修复\n- first"),
            remote("1.0.13", "## 修复\n- second"),
        ];
        let changelog = build_changelog(&release, Some(remote), MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.total_versions, 1);
        assert_eq!(changelog.releases.len(), 1);
        assert_eq!(changelog.releases[0].entries[0].text, "first");
    }

    #[test]
    fn build_changelog_truncates_to_cap_and_reports_total_before_truncation() {
        let release = release_info("1.0.0", "1.0.50", None);
        let remote: Vec<_> = (1..=50)
            .map(|patch| remote(&format!("1.0.{patch}"), "## 修复\n- x"))
            .collect();
        let changelog = build_changelog(&release, Some(remote), MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.total_versions, 50);
        assert_eq!(changelog.releases.len(), MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.releases[0].version, "1.0.50");
        assert_eq!(changelog.releases[39].version, "1.0.11");
        assert_eq!(changelog.source, ChangelogSource::Releases);
    }

    #[test]
    fn build_changelog_falls_back_to_local_notes_when_remote_unavailable() {
        let release = release_info("1.0.12", "1.0.13", Some("## 修复\n- local bug"));
        let changelog = build_changelog(&release, None, MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.source, ChangelogSource::LatestNotes);
        assert_eq!(changelog.total_versions, 1);
        assert_eq!(changelog.releases.len(), 1);
        assert_eq!(changelog.releases[0].version, "1.0.13");
        assert_eq!(
            changelog.releases[0].entries,
            vec![ChangelogEntry {
                category: ChangelogCategory::Fix,
                text: "local bug".into(),
            }]
        );
    }

    #[test]
    fn build_changelog_merges_local_notes_when_remote_release_has_no_entries() {
        let release = release_info("1.0.12", "1.0.13", Some("## 新功能\n- local feature"));
        let remote = vec![remote("1.0.13", "## Installation\n- just install")];
        let changelog = build_changelog(&release, Some(remote), MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.source, ChangelogSource::Releases);
        assert_eq!(changelog.releases.len(), 1);
        assert_eq!(
            changelog.releases[0].entries,
            vec![ChangelogEntry {
                category: ChangelogCategory::Feature,
                text: "local feature".into(),
            }]
        );
    }

    #[test]
    fn build_changelog_prefers_remote_entries_over_local_notes() {
        let release = release_info("1.0.12", "1.0.13", Some("## 新功能\n- local"));
        let remote = vec![remote("1.0.13", "## 修复\n- remote")];
        let changelog = build_changelog(&release, Some(remote), MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.releases[0].entries.len(), 1);
        assert_eq!(changelog.releases[0].entries[0].text, "remote");
    }

    #[test]
    fn build_changelog_local_release_without_notes_adds_version_with_no_entries() {
        let release = release_info("1.0.12", "1.0.13", None);
        let changelog = build_changelog(&release, None, MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.source, ChangelogSource::LatestNotes);
        assert_eq!(changelog.total_versions, 1);
        assert_eq!(changelog.releases.len(), 1);
        assert!(changelog.releases[0].entries.is_empty());
    }

    #[test]
    fn build_changelog_source_is_latest_notes_when_remote_has_no_in_range_hits() {
        let release = release_info("1.0.12", "1.0.13", Some("## 修复\n- local"));
        let remote = vec![remote("1.0.9", "## 修复\n- old")];
        let changelog = build_changelog(&release, Some(remote), MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.source, ChangelogSource::LatestNotes);
        assert_eq!(changelog.total_versions, 1);
        assert_eq!(changelog.releases[0].version, "1.0.13");
    }

    #[test]
    fn build_changelog_invalid_release_version_yields_empty_range() {
        let release = release_info("1.0.12", "not-semver", Some("## 修复\n- local"));
        let changelog = build_changelog(&release, None, MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.total_versions, 0);
        assert!(changelog.releases.is_empty());
        assert_eq!(changelog.source, ChangelogSource::LatestNotes);
    }

    #[test]
    fn build_changelog_normalizes_v_prefixed_remote_versions() {
        let release = release_info("1.0.12", "1.0.13", None);
        let remote = vec![remote("v1.0.13", "## 修复\n- x")];
        let changelog = build_changelog(&release, Some(remote), MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.releases[0].version, "1.0.13");
    }

    #[test]
    fn build_changelog_caps_entries_per_release() {
        let release = release_info("1.0.12", "1.0.13", None);
        let mut body = String::from("## 修复\n");
        for index in 0..80 {
            body.push_str(&format!("- fix {index}\n"));
        }
        let remote = vec![remote("1.0.13", &body)];
        let changelog = build_changelog(&release, Some(remote), MAX_CHANGELOG_RELEASES);
        assert_eq!(changelog.releases[0].entries.len(), MAX_ENTRIES_PER_RELEASE);
    }
}
