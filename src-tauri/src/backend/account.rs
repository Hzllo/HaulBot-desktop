use std::{fs, io, path::Path};

use serde::Deserialize;

const OWNER: &str = "data/account-owner.json";
const SWITCH: &str = "data/account-switch.json";

#[derive(Deserialize)]
struct SwitchRequest {
    id: String,
}

pub(crate) fn managed_root<'a>(
    packaged: bool,
    root: Option<&'a Path>,
    default: Option<&Path>,
) -> Option<&'a Path> {
    root.filter(|dir| packaged && Some(*dir) == default)
}

fn exists_unlinked(path: &Path) -> Result<bool, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(format!("Could not inspect {}: {error}", path.display())),
    };
    #[cfg(windows)]
    let linked = {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    };
    #[cfg(not(windows))]
    let linked = metadata.is_symlink();
    if linked {
        return Err(format!("Refusing linked account path: {}", path.display()));
    }
    Ok(true)
}

fn check_request(root: &Path, id: &str) -> Result<(), String> {
    let path = root.join(SWITCH);
    if id.len() != 32
        || !id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        || !exists_unlinked(root)?
        || !exists_unlinked(&root.join("data"))?
        || !exists_unlinked(&root.join(OWNER))?
        || !exists_unlinked(&path)?
    {
        return Err("Missing or invalid account switch request.".into());
    }
    let raw = fs::read(path).map_err(|error| format!("Cannot read switch request: {error}"))?;
    let request: SwitchRequest =
        serde_json::from_slice(&raw).map_err(|error| format!("Invalid switch request: {error}"))?;
    if request.id != id {
        return Err("The account switch request changed.".into());
    }
    Ok(())
}

pub(crate) fn confirm_switch(
    root: &Path,
    id: &str,
    prompt: impl FnOnce() -> bool,
) -> Result<bool, String> {
    check_request(root, id)?;
    Ok(prompt())
}

/// Only called after both the managed process and its endpoint have stopped.
pub(super) fn prepare(
    root: &Path,
    switch: Option<&str>,
    reset: impl FnOnce() -> Result<(), String>,
) -> Result<bool, String> {
    let owner = root.join(OWNER);
    exists_unlinked(root)?;
    exists_unlinked(&root.join("data"))?;
    if switch.is_none() && exists_unlinked(&owner)? {
        return Ok(false);
    }
    exists_unlinked(&root.join("logs"))?;
    if let Some(id) = switch {
        check_request(root, id)?;
        // A failed reset must never allow a partially cleared account to start.
        fs::remove_file(&owner)
            .map_err(|error| format!("Could not release the local account: {error}"))?;
    }
    reset()?;
    if !exists_unlinked(&owner)? || !owner.is_file() {
        return Err("Local data reset did not finish.".into());
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const REQUEST: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn first_packaged_start_resets_once_and_retries_failed_cleanup() {
        let root = tempdir().unwrap();
        let root = root.path();
        assert!(prepare(root, None, || Err("locked".into())).is_err());
        assert!(prepare(root, None, || Ok(())).is_err(), "missing marker");
        assert!(prepare(root, None, || {
            fs::create_dir_all(root.join("data")).unwrap();
            fs::write(root.join(OWNER), "{}").unwrap();
            Ok(())
        })
        .unwrap());
        assert!(!prepare(root, None, || panic!("already initialized")).unwrap());
    }

    #[test]
    fn only_confirmed_current_request_removes_owner_before_cleanup() {
        let root = tempdir().unwrap();
        let root = root.path();
        fs::create_dir(root.join("data")).unwrap();
        fs::write(root.join(OWNER), "{}").unwrap();
        fs::write(root.join(SWITCH), format!(r#"{{"id":"{REQUEST}"}}"#)).unwrap();
        assert!(!confirm_switch(root, REQUEST, || false).unwrap());
        assert!(root.join(OWNER).exists());
        assert!(confirm_switch(root, REQUEST, || true).unwrap());
        let other = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        assert!(confirm_switch(root, "bad", || panic!("invalid request")).is_err());
        assert!(confirm_switch(root, other, || panic!("stale request")).is_err());
        assert!(prepare(root, Some(other), || panic!("stale request")).is_err());
        assert!(root.join(OWNER).exists());
        assert!(prepare(root, Some(REQUEST), || {
            assert!(!root.join(OWNER).exists());
            fs::write(root.join(OWNER), "{}").unwrap();
            Ok(())
        })
        .unwrap());
    }

    #[test]
    fn developer_and_custom_roots_never_enter_reset() {
        let default = Path::new("home/.haulbot");
        let custom = Path::new("other");
        assert_eq!(managed_root(false, Some(default), Some(default)), None);
        assert_eq!(managed_root(true, Some(custom), Some(default)), None);
        assert_eq!(managed_root(true, None, None), None);
        assert_eq!(
            managed_root(true, Some(default), Some(default)),
            Some(default)
        );
    }

    #[test]
    fn linked_data_does_not_expose_the_external_owner_to_deletion() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("app");
        let external = dir.path().join("external");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&external).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&external, root.join("data")).unwrap();
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd.exe")
            .current_dir(&root)
            .args(["/D", "/C", "mklink", "/J", "data", r"..\external"])
            .status()
            .unwrap()
            .success());
        fs::write(external.join("account-owner.json"), "{}").unwrap();
        fs::write(root.join(SWITCH), format!(r#"{{"id":"{REQUEST}"}}"#)).unwrap();
        assert!(prepare(&root, Some(REQUEST), || panic!("linked")).is_err());
        assert!(external.join("account-owner.json").is_file());
    }
}
