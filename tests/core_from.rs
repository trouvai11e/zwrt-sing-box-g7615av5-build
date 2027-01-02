use serde_json::json;
use sha2::{Digest, Sha256};
use std::{fs, os::unix::fs::PermissionsExt, process::Command};

#[test]
fn reject_bad_handoff_before_network_access() -> anyhow::Result<()> {
    let work = tempfile::tempdir()?;
    let dir = work.path();
    let core = "sing-box-linux-arm64-zxsec.gz";
    let input = dir.join("input");
    fs::create_dir(&input)?;
    let lock = fs::read_to_string("versions.toml")?;
    fs::write(dir.join("versions.toml"), &lock)?;
    let versions: toml::Table = toml::from_str(&lock)?;
    let sha = "1".repeat(40);
    let version = versions["sing_box"]["version"].as_str().unwrap();
    let payload = dir.join("versions.toml");
    let archive = Command::new("gzip").arg("-nc").arg(payload).output()?;
    assert!(archive.status.success());
    fs::write(input.join(core), archive.stdout)?;
    let valid = json!({
        "schema": 1, "mode": "sing-box", "target": "zte_g7615av5", "commit": sha,
        "sing_box_version": format!("{version}-zxsec-111111111111"),
        "versions": versions, "elf_sha256": format!("{:x}", Sha256::digest(lock.as_bytes())),
    });

    for tool in ["node", "curl", "git"] {
        let path = dir.join(tool);
        fs::write(&path, "#!/bin/sh\necho \"$0\" >> requests\nexit 26\n")?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755))?;
    }
    std::os::unix::fs::symlink("/usr/bin/gzip", dir.join("gzip"))?;
    let requests = dir.join("requests");
    let run = |case: &str, expect_request: bool| -> anyhow::Result<()> {
        let result = Command::new(env!("CARGO_BIN_EXE_zwrt-build"))
            .current_dir(dir)
            .env("PATH", dir)
            .env("GITHUB_SHA", &sha)
            .args(["build", "full", "--core-from", "input"])
            .output()?;
        let stderr = String::from_utf8(result.stderr)?;
        assert_eq!(result.status.code(), Some(1), "{case}: {stderr}");
        assert!(result.stdout.is_empty(), "{case}");
        assert_eq!(requests.exists(), expect_request, "{case}: {stderr}");
        Ok(())
    };

    let write_metadata = |metadata: &serde_json::Value| -> anyhow::Result<()> {
        fs::write(input.join("build-info.json"), serde_json::to_vec(metadata)?)?;
        let sums = Command::new("sha256sum")
            .current_dir(&input)
            .args(["build-info.json", core])
            .output()?;
        assert!(sums.status.success());
        fs::write(input.join("SHA256SUMS"), sums.stdout)?;
        Ok(())
    };

    write_metadata(&valid)?;
    run("valid handoff reaches the upstream check", true)?;
    fs::remove_file(&requests)?;
    fs::remove_file(input.join("SHA256SUMS"))?;
    run("missing manifest", false)?;
    for (pointer, value) in [
        ("/commit", "2".repeat(40)),
        ("/versions/go/version", "0.0.0".into()),
        ("/sing_box_version", "wrong-version".into()),
        ("/elf_sha256", "0".repeat(64)),
    ] {
        let mut changed = valid.clone();
        *changed.pointer_mut(pointer).unwrap() = json!(value);
        assert_ne!(changed, valid);
        write_metadata(&changed)?;
        run(pointer, false)?;
    }
    Ok(())
}
