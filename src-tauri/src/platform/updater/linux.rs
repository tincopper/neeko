//! Linux 安装形态：AppImage 环境变量存在才可原地升级，其余（`.deb`）交给包管理器。

use crate::updater::InstallMode;

/// 是否运行在 AppImage 中由 `$APPIMAGE` 判定（AppImage 运行时必然设置该变量）。
#[must_use]
pub fn install_mode() -> InstallMode {
    // 仅探测存在性：值本身是打包时的绝对路径，不需要保留。
    mode_for(std::env::var_os("APPIMAGE").is_some())
}

/// 纯判据：抽出环境探测以便单测（环境变量在测试进程内不可可靠改写）。
const fn mode_for(is_appimage: bool) -> InstallMode {
    if is_appimage {
        InstallMode::InPlace
    } else {
        InstallMode::Manual
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deb_install_is_manual() {
        assert_eq!(mode_for(false), InstallMode::Manual);
    }

    #[test]
    fn appimage_install_is_in_place() {
        assert_eq!(mode_for(true), InstallMode::InPlace);
    }
}
