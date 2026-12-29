use std::{
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use reqwest::{blocking::Client, redirect::Policy, StatusCode};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use super::updater_messages::DESKTOP_UPDATER_MANUAL_DOWNLOAD_URL;
use super::updater_types::{DesktopAppDownloadResult, DesktopAppUpdateCheckResult};

const LATEST: &str = "https://api.github.com/repos/Hzllo/HaulBot-desktop/releases/latest";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    name: Option<String>,
    draft: bool,
    prerelease: bool,
    body: Option<String>,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    digest: Option<String>,
}

struct Installer {
    version: String,
    name: String,
    size: u64,
    sha256: String,
}

// Only an installer selected by the native check can be downloaded by the Dashboard.
#[derive(Default)]
pub(crate) struct DesktopUpdates(Mutex<Option<Installer>>);

fn get(url: &str) -> Result<reqwest::blocking::Response, &'static str> {
    let response = Client::builder()
        .user_agent(concat!("HaulBot/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() == 1
                && attempt.previous()[0].host_str() == Some("github.com")
                && matches!(
                    attempt.url().host_str(),
                    Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
                )
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .and_then(|client| client.get(url).send())
        .map_err(|_| "network")?;
    match response.status() {
        StatusCode::OK | StatusCode::NOT_FOUND => Ok(response),
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => Err("rateLimited"),
        _ => Err("network"),
    }
}

fn select_installer(assets: Vec<Asset>, version: &str, os: &str, arch: &str) -> Option<Installer> {
    let suffix = match (os, arch) {
        ("macos", "aarch64") => "macos_arm64.dmg",
        ("windows", "x86_64") => "windows_x64_setup.exe",
        _ => return None,
    };
    let name = format!("HaulBot_{version}_{suffix}");
    let asset = assets.into_iter().find(|asset| asset.name == name)?;
    let sha256 = asset.digest.as_deref()?.strip_prefix("sha256:")?;
    if !(1..2_u64.pow(31)).contains(&asset.size)
        || sha256.len() != 64
        || !sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    Some(Installer {
        version: version.into(),
        name,
        size: asset.size,
        sha256: sha256.to_ascii_lowercase(),
    })
}

fn check_release(
    current: &Version,
    release: Option<Release>,
    pending: &mut Option<Installer>,
) -> Result<DesktopAppUpdateCheckResult, &'static str> {
    let mut result = DesktopAppUpdateCheckResult {
        ok: true,
        reason: None,
        current_version: current.to_string(),
        latest_version: None,
        has_update: false,
        manual_download_required: true,
        notes: None,
        installer_name: None,
    };
    let Some(release) = release else {
        return Ok(result);
    };
    let version = release.tag_name.strip_prefix('v').ok_or("invalidRelease")?;
    let latest = Version::parse(version).map_err(|_| "invalidRelease")?;
    if release.draft
        || release.prerelease
        || !latest.pre.is_empty()
        || !latest.build.is_empty()
        || release.name != Some(format!("HaulBot v{version}"))
    {
        return Err("invalidRelease");
    }
    result.latest_version = Some(version.into());
    result.notes = release.body;
    result.has_update = latest > *current;
    if result.has_update {
        *pending = select_installer(
            release.assets,
            version,
            std::env::consts::OS,
            std::env::consts::ARCH,
        );
        result.installer_name = pending.as_ref().map(|file| file.name.clone());
        result.manual_download_required = pending.is_none();
    }
    Ok(result)
}

impl DesktopUpdates {
    pub(super) fn check(
        &self,
        current: &Version,
    ) -> Result<DesktopAppUpdateCheckResult, &'static str> {
        if option_env!("HAULBOT_BUILD_ENV") == Some("test") {
            return Err("testBuild");
        }
        let mut pending = self.0.try_lock().map_err(|_| "busy")?;
        *pending = None;
        let response = get(LATEST)?;
        let release = if response.status() == StatusCode::NOT_FOUND {
            None
        } else {
            Some(
                serde_json::from_reader(response.take(1024 * 1024))
                    .map_err(|_| "invalidRelease")?,
            )
        };
        check_release(current, release, &mut pending)
    }

    pub(super) fn download(
        &self,
        version: &str,
        directory: &Path,
        progress: impl FnMut(u8),
    ) -> Result<DesktopAppDownloadResult, &'static str> {
        let mut pending = self.0.try_lock().map_err(|_| "busy")?;
        let file = pending
            .as_ref()
            .filter(|file| file.version == version)
            .ok_or("unavailable")?;
        let url = format!(
            "{DESKTOP_UPDATER_MANUAL_DOWNLOAD_URL}/download/v{version}/{}",
            file.name
        );
        let response = get(&url)?;
        if response.status() != StatusCode::OK {
            return Err("unavailable");
        }
        let path = save_installer(file, response, directory, progress)?;
        *pending = None;
        Ok(DesktopAppDownloadResult { ok: true, path })
    }
}

fn save_installer(
    file: &Installer,
    mut stream: impl Read,
    directory: &Path,
    mut progress: impl FnMut(u8),
) -> Result<PathBuf, &'static str> {
    let path = directory.join(&file.name);
    if path.try_exists().map_err(|_| "saveFailed")? {
        return Err("exists");
    }
    let mut temp = NamedTempFile::new_in(directory).map_err(|_| "saveFailed")?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut received = 0;
    let mut percent = 0;
    loop {
        let count = stream.read(&mut buffer).map_err(|_| "network")?;
        if count == 0 {
            break;
        }
        received += count as u64;
        if received > file.size {
            return Err("checksum");
        }
        temp.write_all(&buffer[..count]).map_err(|_| "saveFailed")?;
        hash.update(&buffer[..count]);
        let next = (received * 100 / file.size) as u8;
        if next > percent {
            percent = next;
            progress(percent);
        }
    }
    if received != file.size || format!("{:x}", hash.finalize()) != file.sha256 {
        return Err("checksum");
    }
    mark_internet_download(temp.path()).map_err(|_| "saveFailed")?;
    temp.persist_noclobber(&path)
        .map_err(|error| match error.error.kind() {
            ErrorKind::AlreadyExists => "exists",
            _ => "saveFailed",
        })?;
    Ok(path)
}

// Preserve the platform's normal safety checks when the user opens the installer.
fn mark_internet_download(_path: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let marker = format!("0081;{:x};HaulBot;", chrono::Utc::now().timestamp());
        let status = std::process::Command::new("/usr/bin/xattr")
            .args(["-w", "com.apple.quarantine", &marker])
            .arg(_path)
            .status()?;
        if !status.success() {
            return Err(std::io::Error::other("Unable to set download quarantine"));
        }
    }
    #[cfg(target_os = "windows")]
    {
        let mut zone = _path.as_os_str().to_owned();
        zone.push(":Zone.Identifier");
        std::fs::write(zone, "[ZoneTransfer]\r\nZoneId=3\r\n")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
