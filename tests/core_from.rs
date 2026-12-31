use std::{fs, os::unix::fs::PermissionsExt, process::Command};

#[test]
fn reject_bad_handoff_before_download() -> anyhow::Result<()> {
    let work = tempfile::tempdir()?;
    let dir = work.path();
    fs::copy("versions.toml", dir.join("versions.toml"))?;
    let curl = dir.join("curl");
    fs::write(&curl, "#!/bin/sh\necho called >> downloads\nexit 26\n")?;
    fs::set_permissions(curl, fs::Permissions::from_mode(0o755))?;
    fs::create_dir(dir.join("empty"))?;
    let fixture = fs::canonicalize("spec/cases/13-core.in/out")?;
    for (source, sha, error) in [
        (dir.join("empty"), "1", "missing SHA256SUMS"),
        (fixture.clone(), "2", "commit mismatch"),
        (fixture, "1", "upstream mismatch"),
    ] {
        let result = Command::new(env!("CARGO_BIN_EXE_zwrt-build"))
            .current_dir(dir)
            .env("PATH", dir)
            .env("GITHUB_SHA", sha.repeat(40))
            .args(["build", "full", "--core-from"])
            .arg(source)
            .output()?;
        let stderr = String::from_utf8(result.stderr)?;
        assert_eq!(result.status.code(), Some(1));
        assert!(result.stdout.is_empty());
        assert!(!dir.join("downloads").exists(), "{stderr}");
        assert!(stderr.contains(error), "{stderr}");
    }
    Ok(())
}
