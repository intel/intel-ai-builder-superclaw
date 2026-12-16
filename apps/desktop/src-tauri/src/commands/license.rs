use std::path::{Path, PathBuf};

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

/// Installed by `packaging/installer/advinst/SuperClaw.aip` into `oss_info`
/// beside `SuperClaw.exe`; the installer's License Agreement page shows the same file.
const LICENSE_AGREEMENT_RTF: &str = "license.rtf";
/// The same terms as plain text, installed beside it. Windows always has an app for `.txt`,
/// so this is what opens when no app is registered for `.rtf` (Windows 11 24H2 and later
/// ship without WordPad).
const LICENSE_AGREEMENT_TXT: &str = "LICENSE.txt";

/// Returned when no License Agreement file is installed beside the executable (Debug and
/// source builds); the UI then opens the license of the source repository instead.
pub const NOT_INSTALLED: &str = "license_agreement_not_installed";

fn oss_info_dir(exe: &Path) -> PathBuf {
    exe.with_file_name("oss_info")
}

/// The installed file to open: the RTF when something can open it, else the text copy.
fn license_agreement_file(oss_info: &Path, can_open_rtf: impl FnOnce() -> bool) -> Option<PathBuf> {
    let rtf = oss_info.join(LICENSE_AGREEMENT_RTF);
    let txt = oss_info.join(LICENSE_AGREEMENT_TXT);
    match (rtf.is_file(), txt.is_file()) {
        (true, false) => Some(rtf),
        (true, true) if can_open_rtf() => Some(rtf),
        (_, true) => Some(txt),
        (false, false) => None,
    }
}

/// Whether an executable is registered to open files with `extension` (e.g. ".rtf").
#[cfg(windows)]
fn has_app_for(extension: &str) -> bool {
    use windows_sys::Win32::UI::Shell::{
        AssocQueryStringW, ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_EXECUTABLE,
    };
    let ext: Vec<u16> = extension.encode_utf16().chain(Some(0)).collect();
    let mut len: u32 = 0;
    // With a null output buffer this only reports the length; ASSOCF_INIT_IGNOREUNKNOWN keeps an
    // unregistered type from resolving to the "Open with" dialog.
    let hr = unsafe {
        AssocQueryStringW(
            ASSOCF_INIT_IGNOREUNKNOWN,
            ASSOCSTR_EXECUTABLE,
            ext.as_ptr(),
            std::ptr::null(),
            std::ptr::null_mut(),
            &mut len,
        )
    };
    hr >= 0 && len > 1
}

#[cfg(not(windows))]
fn has_app_for(_extension: &str) -> bool {
    true
}

/// Opens the installed License Agreement. The path is fixed here rather than taken from the UI,
/// so the opener's path scope stays closed. `Err(NOT_INSTALLED)` and opener failures are both
/// answered by the UI with the source repository's license.
#[tauri::command]
pub fn open_license_agreement(app: AppHandle) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("current_exe: {e}"))?;
    let Some(path) = license_agreement_file(&oss_info_dir(&exe), || has_app_for(".rtf")) else {
        return Err(NOT_INSTALLED.into());
    };
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| format!("Failed to open {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn dir_with(files: &[&str]) -> Dir {
        let dir = std::env::temp_dir().join(format!("superclaw-license-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for f in files {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        Dir(dir)
    }

    #[test]
    fn oss_info_sits_beside_the_exe() {
        let install_dir = Path::new("SuperClaw");
        assert_eq!(
            oss_info_dir(&install_dir.join("SuperClaw.exe")),
            install_dir.join("oss_info")
        );
    }

    #[test]
    fn opens_the_rtf_when_an_app_can() {
        let d = dir_with(&[LICENSE_AGREEMENT_RTF, LICENSE_AGREEMENT_TXT]);
        assert_eq!(
            license_agreement_file(&d.0, || true),
            Some(d.0.join(LICENSE_AGREEMENT_RTF))
        );
    }

    #[test]
    fn opens_the_text_copy_without_an_rtf_app() {
        let d = dir_with(&[LICENSE_AGREEMENT_RTF, LICENSE_AGREEMENT_TXT]);
        assert_eq!(
            license_agreement_file(&d.0, || false),
            Some(d.0.join(LICENSE_AGREEMENT_TXT))
        );
    }

    #[test]
    fn opens_whichever_file_is_installed() {
        let d = dir_with(&[LICENSE_AGREEMENT_TXT]);
        assert_eq!(
            license_agreement_file(&d.0, || true),
            Some(d.0.join(LICENSE_AGREEMENT_TXT))
        );
        let d = dir_with(&[LICENSE_AGREEMENT_RTF]);
        assert_eq!(
            license_agreement_file(&d.0, || false),
            Some(d.0.join(LICENSE_AGREEMENT_RTF))
        );
    }

    #[test]
    fn nothing_to_open_in_a_debug_or_source_build() {
        let d = dir_with(&[]);
        assert_eq!(
            license_agreement_file(&d.0, || panic!("asked about .rtf without an rtf")),
            None
        );
    }

    #[cfg(windows)]
    #[test]
    fn every_windows_can_open_text() {
        assert!(has_app_for(".txt"));
        assert!(!has_app_for(".superclaw-no-such-type"));
    }

    /// The installer ships both files. The public source snapshot does not carry
    /// `packaging/installer/oss_info`, so there is nothing to check there.
    #[test]
    fn the_installer_ships_both_files() {
        let oss_info =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../packaging/installer/oss_info");
        if !oss_info.is_dir() {
            return;
        }
        for f in [LICENSE_AGREEMENT_RTF, LICENSE_AGREEMENT_TXT] {
            assert!(
                oss_info.join(f).is_file(),
                "{} is missing",
                oss_info.join(f).display()
            );
        }
    }
}
