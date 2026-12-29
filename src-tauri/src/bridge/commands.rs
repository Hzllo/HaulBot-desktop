use std::{
    path::PathBuf,
    process::{Command, Stdio},
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use url::Url;

use crate::bridge::plugin_ui_extensions::{
    decide_plugin_ui_extension_request, PluginUiExtensionDecision, PluginUiExtensionGrantResult,
    PluginUiExtensionRuntimeState, PluginUiExtensionsBridgeState,
};
use crate::bridge::updater::DesktopUpdates;
use crate::bridge::updater_messages::resolve_desktop_manual_download_url;
use crate::bridge::updater_types::{
    manual_download_channel_result, manual_download_install_result, DesktopAppDownloadResult,
    DesktopAppUpdateChannelResult, DesktopAppUpdateCheckResult, DesktopAppUpdateResult,
};
use crate::desktop_settings::{self, StartupTheme};
use crate::restart_backend_flow::RestartRequest;
use crate::{
    append_desktop_log, restart_backend_flow, runtime_paths, shell_locale, tray,
    BackendBridgeResult, BackendBridgeState, BackendState, DEFAULT_SHELL_LOCALE,
};

fn parse_openable_url(raw_url: &str) -> Result<Url, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("Missing external URL.".to_string());
    }

    let parsed = Url::parse(trimmed).map_err(|error| format!("Invalid URL: {error}"))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        scheme => Err(format!(
            "Unsupported URL scheme '{scheme}', only http/https are allowed."
        )),
    }
}

#[cfg(target_os = "macos")]
fn open_url_with_system_browser(url: &str) -> Result<(), String> {
    Command::new("open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Failed to run 'open': {error}"))
}

#[cfg(target_os = "windows")]
fn open_url_with_system_browser(url: &str) -> Result<(), String> {
    Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Failed to run 'rundll32': {error}"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_url_with_system_browser(url: &str) -> Result<(), String> {
    Command::new("xdg-open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Failed to run 'xdg-open': {error}"))
}

#[cfg(not(any(target_os = "macos", target_os = "windows", unix)))]
fn open_url_with_system_browser(_url: &str) -> Result<(), String> {
    Err("Opening external URLs is not supported on this platform.".to_string())
}

#[tauri::command]
pub(crate) fn desktop_bridge_is_desktop_runtime() -> bool {
    true
}

#[tauri::command]
pub(crate) fn desktop_bridge_get_backend_state(app_handle: AppHandle) -> BackendBridgeState {
    let state = app_handle.state::<BackendState>();
    state.bridge_state(&app_handle)
}

#[tauri::command]
pub(crate) fn desktop_bridge_set_auth_token(
    app_handle: AppHandle,
    auth_token: Option<String>,
) -> BackendBridgeResult {
    let state = app_handle.state::<BackendState>();
    state.set_restart_auth_token(auth_token.as_deref());
    BackendBridgeResult {
        ok: true,
        reason: None,
    }
}

#[tauri::command]
pub(crate) async fn desktop_bridge_restart_backend(
    app_handle: AppHandle,
    auth_token: Option<String>,
) -> BackendBridgeResult {
    let state = app_handle.state::<BackendState>();
    if restart_backend_flow::is_backend_action_in_progress(&state) {
        return BackendBridgeResult {
            ok: false,
            reason: Some("Backend action already in progress.".to_string()),
        };
    }

    restart_backend_flow::run_restart_backend_task(app_handle, RestartRequest::Backend(auth_token))
        .await
}

#[tauri::command]
pub(crate) async fn desktop_bridge_switch_account(
    webview: tauri::Webview,
    request_id: String,
) -> BackendBridgeResult {
    if !is_main_dashboard(&webview) || !webview.url().is_ok_and(|url| is_account_login(&url)) {
        return BackendBridgeResult {
            ok: false,
            reason: Some("failed".into()),
        };
    }
    restart_backend_flow::run_restart_backend_task(
        webview.app_handle().clone(),
        RestartRequest::SwitchAccount(request_id),
    )
    .await
}

fn is_account_login(url: &Url) -> bool {
    matches!(url.path(), "/" | "/index.html")
        && url.fragment().and_then(|route| route.split('?').next()) == Some("/auth/login")
}

fn confirmed(result: rfd::MessageDialogResult, erase: &str) -> bool {
    matches!(result, rfd::MessageDialogResult::Custom(label) if label == erase)
}

pub(crate) fn confirm_account_switch(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let locale = shell_locale::resolve_shell_locale(
        DEFAULT_SHELL_LOCALE,
        runtime_paths::default_packaged_root_dir(),
    );
    let texts = shell_locale::account_switch_dialog_texts(locale);
    // Tauri maps Esc/close to the second custom button. Require an actual click instead.
    let result = rfd::MessageDialog::new()
        .set_parent(&window)
        .set_level(rfd::MessageLevel::Warning)
        .set_title(texts.title)
        .set_description(texts.message)
        .set_buttons(rfd::MessageButtons::OkCancelCustom(
            texts.cancel.into(),
            texts.erase.into(),
        ))
        .show();
    confirmed(result, texts.erase)
}

#[tauri::command]
pub(crate) fn desktop_bridge_stop_backend(app_handle: AppHandle) -> BackendBridgeResult {
    let state = app_handle.state::<BackendState>();
    if restart_backend_flow::is_backend_action_in_progress(&state) {
        return BackendBridgeResult {
            ok: false,
            reason: Some("Backend action already in progress.".to_string()),
        };
    }

    match state.stop_backend_for_bridge() {
        Ok(()) => BackendBridgeResult {
            ok: true,
            reason: None,
        },
        Err(error) => BackendBridgeResult {
            ok: false,
            reason: Some(error),
        },
    }
}

#[tauri::command]
pub(crate) async fn desktop_bridge_pick_directory(
    app_handle: AppHandle,
    default_path: Option<String>,
) -> Option<String> {
    let mut dialog = app_handle.dialog().file();
    if let Some(default_path) = default_path.filter(|path| !path.trim().is_empty()) {
        dialog = dialog.set_directory(PathBuf::from(default_path));
    }

    tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .ok()
        .flatten()
        .and_then(|path| path.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) fn desktop_bridge_get_plugin_ui_extensions(
    app_handle: AppHandle,
) -> PluginUiExtensionsBridgeState {
    let settings = app_handle.state::<crate::DesktopSettingsCache>().get();
    PluginUiExtensionsBridgeState {
        enabled: settings.plugin_ui_extensions_enabled,
        plugins: settings.plugin_ui_extension_grants,
    }
}

#[tauri::command]
pub(crate) async fn desktop_bridge_request_plugin_ui_extension(
    app_handle: AppHandle,
    plugin: String,
) -> PluginUiExtensionGrantResult {
    let settings = app_handle.state::<crate::DesktopSettingsCache>().get();
    let runtime_state = app_handle.state::<PluginUiExtensionRuntimeState>();
    let decision = decide_plugin_ui_extension_request(
        &plugin,
        settings.plugin_ui_extensions_enabled,
        settings.plugin_ui_extension_grants.contains(&plugin),
        runtime_state.is_declined(&plugin),
        runtime_state.is_prompt_open(),
    );
    match decision {
        PluginUiExtensionDecision::Invalid => {
            return PluginUiExtensionGrantResult::rejected("invalid");
        }
        PluginUiExtensionDecision::Disabled => {
            return PluginUiExtensionGrantResult::rejected("disabled");
        }
        PluginUiExtensionDecision::Granted => return PluginUiExtensionGrantResult::granted(),
        PluginUiExtensionDecision::Declined => {
            return PluginUiExtensionGrantResult::rejected("declined");
        }
        PluginUiExtensionDecision::Busy => {
            return PluginUiExtensionGrantResult::rejected("busy");
        }
        PluginUiExtensionDecision::Prompt => {}
    }

    let Some(_prompt_guard) = runtime_state.try_acquire_prompt() else {
        return PluginUiExtensionGrantResult::rejected("busy");
    };
    let locale = shell_locale::resolve_shell_locale(
        DEFAULT_SHELL_LOCALE,
        runtime_paths::default_packaged_root_dir(),
    );
    let dialog_app_handle = app_handle.clone();
    let dialog_plugin = plugin.clone();
    let dialog_result = tauri::async_runtime::spawn_blocking(move || {
        let texts = shell_locale::plugin_ui_extension_dialog_texts(locale, &dialog_plugin);
        dialog_app_handle
            .dialog()
            .message(texts.message)
            .title(texts.title)
            .buttons(MessageDialogButtons::OkCancelCustom(
                texts.allow.to_string(),
                texts.deny.to_string(),
            ))
            .blocking_show()
    })
    .await;
    let granted = match dialog_result {
        Ok(granted) => granted,
        Err(error) => {
            append_desktop_log(&format!(
                "plugin UI extension authorization dialog failed: {error}"
            ));
            return PluginUiExtensionGrantResult::rejected("error");
        }
    };
    if !granted {
        runtime_state.mark_declined(&plugin);
        return PluginUiExtensionGrantResult::rejected("declined");
    }

    match app_handle
        .state::<crate::DesktopSettingsCache>()
        .update(|_| {
            crate::desktop_settings::grant_plugin_ui_extension(
                runtime_paths::default_packaged_root_dir().as_deref(),
                &plugin,
            )
        }) {
        Ok(()) => PluginUiExtensionGrantResult::granted(),
        Err(error) => {
            append_desktop_log(&format!(
                "failed to persist plugin UI extension grant for {plugin}: {error}"
            ));
            PluginUiExtensionGrantResult::rejected("error")
        }
    }
}

#[tauri::command]
pub(crate) fn desktop_bridge_open_external_url(url: String) -> BackendBridgeResult {
    let parsed = match parse_openable_url(&url) {
        Ok(parsed) => parsed,
        Err(error) => {
            return BackendBridgeResult {
                ok: false,
                reason: Some(error),
            };
        }
    };

    match open_url_with_system_browser(parsed.as_ref()) {
        Ok(()) => BackendBridgeResult {
            ok: true,
            reason: None,
        },
        Err(error) => BackendBridgeResult {
            ok: false,
            reason: Some(error),
        },
    }
}

#[tauri::command]
pub(crate) fn desktop_bridge_open_repair_install() -> BackendBridgeResult {
    let url = resolve_desktop_manual_download_url();
    let parsed = match parse_openable_url(&url) {
        Ok(parsed) => parsed,
        Err(error) => {
            return BackendBridgeResult {
                ok: false,
                reason: Some(error),
            };
        }
    };

    match open_url_with_system_browser(parsed.as_ref()) {
        Ok(()) => BackendBridgeResult {
            ok: true,
            reason: None,
        },
        Err(error) => BackendBridgeResult {
            ok: false,
            reason: Some(error),
        },
    }
}

fn is_main_dashboard(webview: &tauri::Webview) -> bool {
    let app = webview.app_handle();
    let backend = app.state::<BackendState>();
    webview.label() == "main"
        && webview.url().is_ok_and(|url| {
            crate::bridge::desktop::should_inject_desktop_bridge(&backend.backend_url, &url)
        })
}

#[tauri::command]
pub(crate) fn desktop_bridge_dashboard_loaded(
    webview: tauri::Webview,
    revision: u64,
) -> Result<(), String> {
    let app = webview.app_handle().clone();
    crate::ui_dispatch::run_on_main_thread_dispatch(&app, "finish Dashboard load", move |app| {
        if is_main_dashboard(&webview) {
            crate::app_runtime::dashboard_loaded(app, revision);
        }
    })
}

#[tauri::command]
pub(crate) fn desktop_bridge_set_startup_theme(
    webview: tauri::Webview,
    theme: StartupTheme,
    revision: u64,
) -> Result<(), String> {
    if !is_main_dashboard(&webview) {
        return Err("Startup theme can only be set by the desktop Dashboard.".into());
    }

    let app = webview.app_handle();
    let settings = app.state::<crate::DesktopSettingsCache>();
    let packaged_root_dir = runtime_paths::default_packaged_root_dir();
    app.state::<crate::bridge::desktop::StartupThemeWrites>()
        .save_current(revision, || {
            settings.update(|_| {
                desktop_settings::write_startup_theme(packaged_root_dir.as_deref(), theme)
            })
        })
        .map_err(|error| {
            append_desktop_log(&format!("failed to persist startup theme: {error}"));
            "Failed to save startup theme.".into()
        })
}

#[tauri::command]
pub(crate) fn desktop_bridge_set_window_theme(
    app_handle: AppHandle,
    theme: Option<String>,
) -> BackendBridgeResult {
    let Some(window) = app_handle.get_webview_window("main") else {
        return BackendBridgeResult {
            ok: false,
            reason: Some("main window not found".to_string()),
        };
    };

    let theme = match theme.as_deref() {
        Some("dark") => Some(tauri::Theme::Dark),
        Some("light") => Some(tauri::Theme::Light),
        _ => None,
    };

    match window.set_theme(theme) {
        Ok(()) => BackendBridgeResult {
            ok: true,
            reason: None,
        },
        Err(error) => BackendBridgeResult {
            ok: false,
            reason: Some(error.to_string()),
        },
    }
}

/// Minimizes the main window (used by the custom caption buttons on Windows,
/// where the native title bar is disabled).
#[tauri::command]
pub(crate) fn desktop_bridge_minimize_window(app_handle: AppHandle) -> BackendBridgeResult {
    let Some(window) = app_handle.get_webview_window("main") else {
        return BackendBridgeResult {
            ok: false,
            reason: Some("main window not found".to_string()),
        };
    };
    match window.minimize() {
        Ok(()) => BackendBridgeResult {
            ok: true,
            reason: None,
        },
        Err(error) => BackendBridgeResult {
            ok: false,
            reason: Some(error.to_string()),
        },
    }
}

/// Toggles the main window's maximized state (custom caption buttons).
#[tauri::command]
pub(crate) fn desktop_bridge_toggle_maximize_window(app_handle: AppHandle) -> BackendBridgeResult {
    let Some(window) = app_handle.get_webview_window("main") else {
        return BackendBridgeResult {
            ok: false,
            reason: Some("main window not found".to_string()),
        };
    };
    let result = match window.is_maximized() {
        Ok(true) => window.unmaximize(),
        Ok(false) => window.maximize(),
        Err(error) => {
            return BackendBridgeResult {
                ok: false,
                reason: Some(error.to_string()),
            };
        }
    };
    match result {
        Ok(()) => BackendBridgeResult {
            ok: true,
            reason: None,
        },
        Err(error) => BackendBridgeResult {
            ok: false,
            reason: Some(error.to_string()),
        },
    }
}

/// Closes the main window (custom caption buttons).
#[tauri::command]
pub(crate) fn desktop_bridge_close_window(app_handle: AppHandle) -> BackendBridgeResult {
    let Some(window) = app_handle.get_webview_window("main") else {
        return BackendBridgeResult {
            ok: false,
            reason: Some("main window not found".to_string()),
        };
    };
    match window.close() {
        Ok(()) => BackendBridgeResult {
            ok: true,
            reason: None,
        },
        Err(error) => BackendBridgeResult {
            ok: false,
            reason: Some(error.to_string()),
        },
    }
}

#[tauri::command]
pub(crate) fn desktop_bridge_set_shell_locale(
    app_handle: AppHandle,
    locale: Option<String>,
) -> BackendBridgeResult {
    let packaged_root_dir = runtime_paths::default_packaged_root_dir();
    match shell_locale::write_cached_shell_locale(locale.as_deref(), packaged_root_dir.as_deref()) {
        Ok(()) => {
            tray::labels::update_tray_menu_labels(
                &app_handle,
                DEFAULT_SHELL_LOCALE,
                append_desktop_log,
            );
            BackendBridgeResult {
                ok: true,
                reason: None,
            }
        }
        Err(error) => {
            append_desktop_log(&format!("failed to persist shell locale: {error}"));
            BackendBridgeResult {
                ok: false,
                reason: Some(error),
            }
        }
    }
}

#[tauri::command]
pub(crate) fn desktop_bridge_get_app_update_channel() -> DesktopAppUpdateChannelResult {
    manual_download_channel_result()
}

#[tauri::command]
pub(crate) fn desktop_bridge_set_app_update_channel(
    channel: String,
) -> DesktopAppUpdateChannelResult {
    let _ = channel;
    manual_download_channel_result()
}

#[tauri::command]
pub(crate) async fn desktop_bridge_check_app_update(
    webview: tauri::Webview,
) -> Result<DesktopAppUpdateCheckResult, &'static str> {
    if !is_main_dashboard(&webview) {
        return Err("forbidden");
    }
    tauri::async_runtime::spawn_blocking(move || {
        webview
            .state::<DesktopUpdates>()
            .check(&webview.app_handle().package_info().version)
    })
    .await
    .map_err(|_| "checkFailed")?
}

#[tauri::command]
pub(crate) async fn desktop_bridge_download_app_update(
    webview: tauri::Webview,
    version: String,
) -> Result<DesktopAppDownloadResult, &'static str> {
    if !is_main_dashboard(&webview) {
        return Err("forbidden");
    }
    tauri::async_runtime::spawn_blocking(move || {
        let directory = webview.path().download_dir().map_err(|_| "saveFailed")?;
        webview
            .state::<DesktopUpdates>()
            .download(&version, &directory, |percent| {
                let _ = webview.emit_to(
                    tauri::EventTarget::webview(webview.label()),
                    "astrbot://app-update-progress",
                    percent,
                );
            })
    })
    .await
    .map_err(|_| "saveFailed")?
}

#[tauri::command]
pub(crate) async fn desktop_bridge_install_app_update() -> DesktopAppUpdateResult {
    manual_download_install_result()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_switch_requires_the_login_page_and_explicit_erase_button() {
        let login =
            Url::parse("http://127.0.0.1:6185/?astrbot_bundle=test#/auth/login?redirect=/welcome")
                .unwrap();
        assert!(is_account_login(&login));
        assert!(!is_account_login(&login.join("#/chat/room").unwrap()));
        assert!(!is_account_login(
            &login.join("/api/plugin#/auth/login").unwrap()
        ));
        use rfd::MessageDialogResult::{Cancel, Custom};
        assert!(!confirmed(Cancel, "清空并切换"));
        assert!(!confirmed(Custom("取消".into()), "清空并切换"));
        assert!(confirmed(Custom("清空并切换".into()), "清空并切换"));
    }
}
