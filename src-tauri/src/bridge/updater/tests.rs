use super::*;
use std::fs;

fn asset(suffix: &str) -> Asset {
    Asset {
        name: format!("HaulBot_4.30.10_{suffix}"),
        size: 3,
        digest: Some(format!("sha256:{:x}", Sha256::digest(b"abc"))),
    }
}

fn release() -> Release {
    Release {
        tag_name: "v4.30.10".into(),
        name: Some("HaulBot v4.30.10".into()),
        draft: false,
        prerelease: false,
        body: Some("## Notes".into()),
        assets: vec![asset("macos_arm64.dmg"), asset("windows_x64_setup.exe")],
    }
}

#[test]
fn checks_only_stable_product_versions_and_never_downgrades() {
    let current = Version::new(4, 30, 4);
    let empty = check_release(&current, None, &mut None).unwrap();
    assert_eq!(empty.latest_version, None);
    assert!(!empty.has_update);
    let mut pending = None;
    let result = check_release(&current, Some(release()), &mut pending).unwrap();
    let json = serde_json::to_value(result).unwrap();
    assert_eq!(json["currentVersion"], "4.30.4");
    assert_eq!(json["latestVersion"], "4.30.10");
    assert_eq!(json["notes"], "## Notes");
    assert_eq!(json["hasUpdate"], true);
    for patch in [10, 11] {
        let result =
            check_release(&Version::new(4, 30, patch), Some(release()), &mut None).unwrap();
        assert!(!result.has_update);
        assert!(result.installer_name.is_none());
    }
    for invalid in [
        Release {
            draft: true,
            ..release()
        },
        Release {
            prerelease: true,
            ..release()
        },
        Release {
            name: Some("Other product".into()),
            ..release()
        },
        Release {
            tag_name: "v4.30.10-rc.1".into(),
            name: Some("HaulBot v4.30.10-rc.1".into()),
            ..release()
        },
        Release {
            tag_name: "v4.30.10/../../../bad".into(),
            ..release()
        },
    ] {
        assert_eq!(
            check_release(&current, Some(invalid), &mut None),
            Err("invalidRelease")
        );
    }
}

#[test]
fn only_exact_production_assets_with_a_valid_digest_are_downloadable() {
    for (os, arch, suffix) in [
        ("macos", "aarch64", "macos_arm64.dmg"),
        ("windows", "x86_64", "windows_x64_setup.exe"),
    ] {
        let installer = select_installer(release().assets, "4.30.10", os, arch).unwrap();
        assert_eq!(installer.name, asset(suffix).name);
        assert!(select_installer(release().assets, "4.30.11", os, arch).is_none());
        for invalid in [
            asset(&format!("test_{suffix}")),
            Asset {
                digest: None,
                ..asset(suffix)
            },
            Asset {
                digest: Some("sha256:bad".into()),
                ..asset(suffix)
            },
            Asset {
                size: 0,
                ..asset(suffix)
            },
            Asset {
                size: 1 << 31,
                ..asset(suffix)
            },
        ] {
            assert!(select_installer(vec![invalid], "4.30.10", os, arch).is_none());
        }
    }
    assert!(select_installer(release().assets, "4.30.10", "macos", "x86_64").is_none());
}

#[test]
fn rejects_unchecked_stale_and_concurrent_downloads_without_network() {
    let state = DesktopUpdates::default();
    let dir = tempfile::tempdir().unwrap();
    let download = || {
        state
            .download("../untrusted", dir.path(), |_| {})
            .unwrap_err()
    };
    assert_eq!(download(), "unavailable");
    let mut pending = state.0.lock().unwrap();
    *pending = select_installer(release().assets, "4.30.10", "windows", "x86_64");
    assert_eq!(download(), "busy");
    drop(pending);
    assert_eq!(download(), "unavailable");
}

#[test]
fn failed_downloads_leave_no_installer_or_temporary_file() {
    let dir = tempfile::tempdir().unwrap();
    let file = select_installer(release().assets, "4.30.10", "macos", "aarch64").unwrap();
    for bytes in ["ab", "abcd", "bad"] {
        assert_eq!(
            save_installer(&file, bytes.as_bytes(), dir.path(), |_| {}),
            Err("checksum")
        );
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    let mut progress = Vec::new();
    let path = save_installer(&file, b"abc".as_slice(), dir.path(), |p| progress.push(p)).unwrap();
    assert_eq!(progress, [100]);
    assert_eq!(fs::read(&path).unwrap(), b"abc");
    #[cfg(target_os = "macos")]
    assert!(std::process::Command::new("/usr/bin/xattr")
        .args(["-p", "com.apple.quarantine"])
        .arg(&path)
        .output()
        .unwrap()
        .status
        .success());
    fs::write(&path, "existing").unwrap();
    assert_eq!(
        save_installer(&file, b"abc".as_slice(), dir.path(), |_| {}),
        Err("exists")
    );
    assert_eq!(fs::read(&path).unwrap(), b"existing");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}
