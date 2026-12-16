use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, LogicalSize, Manager};

/// Sent to the window whose close was held because setup is still running.
pub const SETUP_CLOSE_REQUESTED_EVENT: &str = "superclaw://setup-close-requested";

#[derive(Debug, PartialEq, Eq)]
pub enum CloseRequestAction {
    Close,
    AskUser,
}

/// Holds a window close while the UI reports setup in progress (#4064).
pub struct SetupCloseGuard {
    active: AtomicBool,
    prompt_pending: AtomicBool,
}

impl SetupCloseGuard {
    pub const fn new() -> Self {
        Self {
            active: AtomicBool::new(false),
            prompt_pending: AtomicBool::new(false),
        }
    }

    pub fn set(&self, active: bool) {
        self.active.store(active, Ordering::SeqCst);
        self.prompt_pending.store(false, Ordering::SeqCst);
    }

    /// A second close while the first prompt is unanswered closes, so a webview
    /// that never answers cannot make the window impossible to close.
    pub fn on_close_requested(&self) -> CloseRequestAction {
        if !self.active.load(Ordering::SeqCst) || self.prompt_pending.swap(true, Ordering::SeqCst) {
            return CloseRequestAction::Close;
        }
        CloseRequestAction::AskUser
    }
}

pub static SETUP_CLOSE_GUARD: SetupCloseGuard = SetupCloseGuard::new();

/// The UI calls this when setup starts or stops, and again when the user
/// chooses to keep setup running, which re-arms the prompt.
#[tauri::command]
pub fn set_setup_close_guard(active: bool) {
    SETUP_CLOSE_GUARD.set(active);
}

/// Set (or clear) the minimum inner size of the main window.
/// Pass `width`/`height` > 0 to enforce a minimum; pass exactly 0/0 to clear it.
/// Any other combination (e.g. one dimension zero, negative values) is rejected.
#[tauri::command]
pub fn set_window_min_size(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    if width == 0.0 && height == 0.0 {
        window
            .set_min_size(None::<LogicalSize<f64>>)
            .map_err(|e| format!("Failed to clear min size: {e}"))
    } else if width > 0.0 && height > 0.0 {
        window
            .set_min_size(Some(LogicalSize::new(width, height)))
            .map_err(|e| format!("Failed to set min size: {e}"))
    } else {
        Err(format!(
            "Invalid min size ({width}x{height}): both dimensions must be positive, or both must be 0 to clear"
        ))
    }
}

/// Set the inner size of the main window.
/// Both `width` and `height` must be positive.
#[tauri::command]
pub fn set_window_size(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    if width <= 0.0 || height <= 0.0 {
        return Err(format!(
            "Invalid window size ({width}x{height}): both dimensions must be positive"
        ));
    }
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    window
        .set_size(LogicalSize::new(width, height))
        .map_err(|e| format!("Failed to set window size: {e}"))
}

/// Lets the next app SuperClaw opens, such as the browser, come to the front.
/// Windows only lets the foreground app pass that on; without it, a page opened
/// without a click in SuperClaw (the Gmail guide's sign-in) opens behind it.
#[tauri::command]
pub fn allow_browser_foreground() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};
        // SAFETY: no pointers; fails harmlessly when SuperClaw is not in front.
        unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    }
}

/// Set window decorations (titlebar) visibility.
/// When `decorations` is false, the native titlebar is hidden.
/// This is useful for tiling window managers on Linux (e.g., Hyprland, i3, sway).
#[tauri::command]
pub fn set_window_decorations(app: AppHandle, decorations: bool) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;

    window
        .set_decorations(decorations)
        .map_err(|e| format!("Failed to set decorations: {e}"))
}

#[cfg(test)]
mod setup_close_guard_tests {
    use super::{CloseRequestAction, SetupCloseGuard};

    #[test]
    fn closes_when_no_setup_is_running() {
        let guard = SetupCloseGuard::new();
        assert_eq!(guard.on_close_requested(), CloseRequestAction::Close);
    }

    #[test]
    fn asks_the_user_while_setup_is_running() {
        let guard = SetupCloseGuard::new();
        guard.set(true);
        assert_eq!(guard.on_close_requested(), CloseRequestAction::AskUser);
    }

    #[test]
    fn a_second_close_before_the_user_answers_closes() {
        let guard = SetupCloseGuard::new();
        guard.set(true);
        guard.on_close_requested();
        assert_eq!(guard.on_close_requested(), CloseRequestAction::Close);
    }

    #[test]
    fn keeping_setup_running_asks_again_on_the_next_close() {
        let guard = SetupCloseGuard::new();
        guard.set(true);
        guard.on_close_requested();
        guard.set(true);
        assert_eq!(guard.on_close_requested(), CloseRequestAction::AskUser);
    }

    #[test]
    fn closes_after_setup_finishes() {
        let guard = SetupCloseGuard::new();
        guard.set(true);
        guard.set(false);
        assert_eq!(guard.on_close_requested(), CloseRequestAction::Close);
    }
}
