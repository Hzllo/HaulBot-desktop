use std::{sync::atomic::Ordering, time::Instant};

use tauri::{AppHandle, Manager};

use crate::bridge::plugin_ui_extensions::PluginUiExtensionRuntimeState;
use crate::{
    append_restart_log, backend::account, bridge::commands, runtime_paths, AtomicFlagGuard,
    BackendBridgeResult, BackendState,
};

const SWITCH_CANCELLED: &str = "cancelled";

pub(crate) enum RestartRequest {
    Backend(Option<String>),
    SwitchAccount(String),
}

fn do_restart_backend(app_handle: &AppHandle, request: RestartRequest) -> Result<(), String> {
    let state = app_handle.state::<BackendState>();
    let _spawn_guard = AtomicFlagGuard::try_set(&state.is_spawning)
        .ok_or_else(|| "Backend action already in progress.".to_string())?;
    let _restart_guard = AtomicFlagGuard::try_set(&state.is_restarting)
        .ok_or_else(|| "Backend action already in progress.".to_string())?;
    match request {
        RestartRequest::Backend(token) => state.restart_backend(app_handle, token.as_deref()),
        RestartRequest::SwitchAccount(id) => {
            let plan = state.resolve_launch_plan(app_handle)?;
            let root = account::managed_root(
                plan.packaged_mode,
                plan.root_dir.as_deref(),
                runtime_paths::default_packaged_root_dir().as_deref(),
            )
            .ok_or("Account switching requires the default packaged data directory.")?;
            state.live_child_pid()?;
            let extensions = app_handle.state::<PluginUiExtensionRuntimeState>();
            let _dialog = extensions
                .try_acquire_prompt()
                .ok_or("A plugin authorization is pending.")?;
            if !account::confirm_switch(root, &id, || commands::confirm_account_switch(app_handle))?
            {
                return Err(SWITCH_CANCELLED.into());
            }
            if state.is_quitting() {
                return Err("Desktop is exiting.".into());
            }
            state.stop_backend_for_restart_flow()?;
            state.start_backend_process(app_handle, &plan, Some(&id))?;
            extensions.clear_declined();
            state.wait_for_backend(&plan)
        }
    }
}

pub fn is_backend_action_in_progress(state: &BackendState) -> bool {
    state.is_spawning.load(Ordering::Relaxed) || state.is_restarting.load(Ordering::Relaxed)
}

pub async fn run_restart_backend_task(
    app_handle: AppHandle,
    request: RestartRequest,
) -> BackendBridgeResult {
    let app_handle_for_worker = app_handle.clone();
    let started = Instant::now();
    let switching = matches!(request, RestartRequest::SwitchAccount(_));
    let mut result = match tauri::async_runtime::spawn_blocking(move || {
        do_restart_backend(&app_handle_for_worker, request)
    })
    .await
    {
        Ok(Ok(())) => BackendBridgeResult {
            ok: true,
            reason: None,
        },
        Ok(Err(error)) => BackendBridgeResult {
            ok: false,
            reason: Some(error),
        },
        Err(error) => BackendBridgeResult {
            ok: false,
            reason: Some(format!("Backend restart task failed: {error}")),
        },
    };
    if result.ok && !switching {
        crate::install_link::resume_pending(&app_handle);
    } else if switching && !result.ok && result.reason.as_deref() != Some(SWITCH_CANCELLED) {
        append_restart_log(&format!(
            "account switch failed elapsed_ms={}: {:?}",
            started.elapsed().as_millis(),
            result.reason
        ));
        result.reason = Some("failed".into());
    }
    result
}
