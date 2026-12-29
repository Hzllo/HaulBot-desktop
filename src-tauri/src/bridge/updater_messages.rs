pub(crate) const DESKTOP_UPDATER_MANUAL_DOWNLOAD_REASON: &str =
    "HaulBot uses full installers for updates. Download the current package from the HaulBot distribution, quit HaulBot, and replace the application.";
pub(super) const DESKTOP_UPDATER_MANUAL_DOWNLOAD_URL: &str =
    "https://github.com/Hzllo/HaulBot-desktop/releases";

pub(crate) fn resolve_desktop_manual_download_url() -> String {
    DESKTOP_UPDATER_MANUAL_DOWNLOAD_URL.to_string()
}

pub(crate) fn desktop_manual_download_reason() -> String {
    format!(
        "{DESKTOP_UPDATER_MANUAL_DOWNLOAD_REASON} {}",
        resolve_desktop_manual_download_url()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_download_uses_the_haulbot_distribution() {
        assert_eq!(
            resolve_desktop_manual_download_url(),
            "https://github.com/Hzllo/HaulBot-desktop/releases"
        );
        let reason = desktop_manual_download_reason();
        assert!(reason.contains("HaulBot"));
        assert!(reason.contains("https://github.com/Hzllo/HaulBot-desktop/releases"));
        assert!(!reason.contains("AstrBotDevs"));
    }
}
