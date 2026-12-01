use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopAppUpdateCheckResult {
    pub ok: bool,
    pub reason: Option<String>,
    pub current_version: Option<String>,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub manual_download_required: bool,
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

pub(crate) fn manual_download_check_result(current_version: &str) -> DesktopAppUpdateCheckResult {
    DesktopAppUpdateCheckResult {
        ok: true,
        reason: Some(super::updater_messages::desktop_manual_download_reason()),
        current_version: Some(current_version.to_string()),
        latest_version: None,
        has_update: false,
        manual_download_required: true,
    }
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
    fn check_describes_manual_distribution_without_claiming_a_remote_version() {
        let result = manual_download_check_result("4.30.0-beta.2");
        let json = serde_json::to_value(result).expect("serialize update result");
        assert_eq!(json["ok"], true);
        assert_eq!(json["currentVersion"], "4.30.0-beta.2");
        assert_eq!(json["latestVersion"], serde_json::Value::Null);
        assert_eq!(json["hasUpdate"], false);
        assert_eq!(json["manualDownloadRequired"], true);
        assert!(json["reason"]
            .as_str()
            .unwrap()
            .contains("https://github.com/Hzllo/HaulBot-desktop/releases"));
    }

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
