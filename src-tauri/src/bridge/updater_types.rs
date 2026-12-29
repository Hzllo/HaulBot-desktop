use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopAppUpdateCheckResult {
    pub ok: bool,
    pub reason: Option<String>,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub manual_download_required: bool,
    pub notes: Option<String>,
    pub installer_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct DesktopAppDownloadResult {
    pub ok: bool,
    pub path: std::path::PathBuf,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopAppUpdateResult {
    pub ok: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopAppUpdateChannelResult {
    pub ok: bool,
    pub reason: Option<String>,
    pub channel: Option<String>,
}

pub(crate) fn manual_download_install_result() -> DesktopAppUpdateResult {
    DesktopAppUpdateResult {
        ok: false,
        reason: Some(super::updater_messages::desktop_manual_download_reason()),
    }
}

pub(crate) fn manual_download_channel_result() -> DesktopAppUpdateChannelResult {
    DesktopAppUpdateChannelResult {
        ok: false,
        reason: Some(super::updater_messages::desktop_manual_download_reason()),
        channel: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installation_and_channel_changes_explain_the_manual_workflow() {
        let install = manual_download_install_result();
        assert!(!install.ok);
        assert!(install.reason.as_deref().unwrap().contains("quit HaulBot"));
        let channel = manual_download_channel_result();
        assert!(!channel.ok);
        assert_eq!(channel.channel, None);
    }
}
