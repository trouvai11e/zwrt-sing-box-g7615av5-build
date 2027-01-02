use super::*;
use crate::{firmware, sing_box};
use serde_json::json;
use std::os::fd::AsFd;
use std::{
    io::Write,
    path::Path,
    process::Stdio,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

pub(crate) fn phase<T>(name: &str, run: impl FnOnce() -> Result<T>) -> Result<T> {
    let actions = env::var_os("GITHUB_ACTIONS").is_some();
    if actions {
        eprintln!("::group::{name}");
    } else {
        eprintln!("==> {name}");
    }
    let start = Instant::now();
    let result = run();
    let seconds = start.elapsed().as_secs_f64();
    let status = if result.is_ok() { "OK" } else { "FAILED" };
    if actions {
        eprintln!("::endgroup::");
        if env::var_os("ZWRT_SAMPLE_STAGES").is_some()
            && let Err(e) = execute(
                Command::new("node").args(["ci/runner.cjs", "sample", name]),
                "sample resources",
            )
        {
            eprintln!("Cannot sample {name}: {e}");
        }
        if let Some(path) = env::var_os("GITHUB_STEP_SUMMARY")
            && let Err(err) = fs::OpenOptions::new()
                .append(true)
                .open(path)
                .and_then(|mut f| writeln!(f, "| {name} | {seconds:.1} s | {status} |"))
        {
            eprintln!("Cannot write build summary: {err}");
        }
    }
    eprintln!("{name}: {status} ({seconds:.1}s)");
    result.map_err(|err| anyhow::anyhow!("{name}: {err:#}"))
}

pub(crate) fn execute(cmd: &mut Command, stage: &str) -> Result<()> {
    let status = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::from(std::io::stderr().as_fd().try_clone_to_owned()?))
        .status()
        .with_context(|| format!("{stage}: failed to start"))?;
    ensure!(status.success(), "{stage}: {status}");
    Ok(())
}
pub(crate) fn output(cmd: &mut Command, stage: &str) -> Result<String> {
    let out = cmd
        .stdin(Stdio::null())
        .stderr(Stdio::inherit())
        .output()
        .with_context(|| format!("{stage}: failed to start"))?;
    ensure!(out.status.success(), "{stage}: {}", out.status);
    let mut value = String::from_utf8(out.stdout)?;
    if value.ends_with('\n') {
        value.pop();
    }
    Ok(value)
}
// Only the idempotent fetch is retried. Revision and patch checks always fail closed.
fn retry_fetch(mut fetch: impl FnMut() -> Result<()>, mut wait: impl FnMut(u64)) -> Result<()> {
    for delay in [2, 5] {
        match fetch() {
            Ok(()) => return Ok(()),
            Err(error) => eprintln!("{error}, retrying in {delay}s"),
        }
        wait(delay);
    }
    fetch()
}

pub(crate) fn get(src: &Source, dir: &Path, patches: Option<&str>) -> Result<()> {
    fs::create_dir(dir)?;
    let git = || {
        let mut c = Command::new("git");
        c.current_dir(dir).env("GIT_TERMINAL_PROMPT", "0");
        c
    };
    execute(git().args(["init", "-q"]), "git init")?;
    retry_fetch(
        || {
            execute(
                git().args(["fetch", "--no-tags", "--depth=1", &src.repo, &src.commit]),
                "fetch locked source",
            )
        },
        |seconds| std::thread::sleep(std::time::Duration::from_secs(seconds)),
    )?;
    execute(
        git().args(["checkout", "--detach", "-q", &src.commit]),
        "checkout",
    )?;
    ensure!(
        output(git().args(["rev-parse", "HEAD"]), "source commit")? == src.commit,
        "source mismatch"
    );
    if let Some(folder) = patches {
        let mut entries = fs::read_dir(folder)?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by_key(|e| e.file_name());
        ensure!(!entries.is_empty(), "missing patches: {folder}");
        for entry in entries {
            let p = entry.path().canonicalize()?;
            ensure!(
                entry.file_type()?.is_file() && p.extension().is_some_and(|s| s == "patch"),
                "unexpected patch entry"
            );
            execute(
                git()
                    .args(["apply", "--index", "--whitespace=nowarn"])
                    .arg(&p),
                &format!("apply {}", entry.file_name().display()),
            )?;
        }
    }
    Ok(())
}

// getver.sh needs commits and base-files COMMITCOUNT walks historical trees.
// Omit old file contents only, or git will fetch trees during make download.
pub(crate) fn zwrt_revision(src: &Source, dir: &Path) -> Result<String> {
    let git = || {
        let mut cmd = Command::new("git");
        cmd.current_dir(dir).env("GIT_TERMINAL_PROMPT", "0");
        cmd
    };
    execute(
        git().args(["remote", "add", "-t", "pinned", "origin", &src.repo]),
        "configure ZWRT history",
    )?;
    let pinned = format!("{}:refs/remotes/origin/pinned", src.commit);
    retry_fetch(
        || {
            execute(
                git().args([
                    "fetch",
                    "--no-tags",
                    "--unshallow",
                    "--filter=blob:none",
                    "origin",
                    &pinned,
                ]),
                "fetch ZWRT history",
            )
        },
        |seconds| std::thread::sleep(std::time::Duration::from_secs(seconds)),
    )?;
    execute(
        git().args(["switch", "-q", "--track", "-c", "pinned", "origin/pinned"]),
        "track pinned ZWRT commit",
    )?;
    ensure!(
        output(git().args(["rev-parse", "HEAD"]), "ZWRT HEAD")? == src.commit,
        "ZWRT history mismatch"
    );
    let count = output(
        git()
            .current_dir(dir.join("package/base-files"))
            .env("GIT_ALLOW_PROTOCOL", "")
            .args(["rev-list", "--count", "HEAD", "."]),
        "offline base-files commit count",
    )?;
    ensure!(count.parse::<u64>()? > 0, "missing base-files history");
    eprintln!("Offline base-files commit count: {count}");
    execute(
        git().args(["config", "--local", "core.abbrev", "10"]),
        "ZWRT short SHA",
    )?;
    let rev = output(
        Command::new("./scripts/getver.sh").current_dir(dir),
        "ZWRT revision",
    )?;
    ensure!(
        valid_revision(&rev, &src.commit),
        "invalid ZWRT revision: {rev}"
    );
    Ok(rev)
}

fn valid_revision(rev: &str, commit: &str) -> bool {
    rev.strip_prefix('r')
        .and_then(|s| s.split_once('-'))
        .is_some_and(|(n, sha)| {
            !n.is_empty()
                && !n.starts_with('0')
                && n.bytes().all(|b| b.is_ascii_digit())
                && sha.len() >= 10
                && commit.starts_with(sha)
        })
}

pub(crate) fn setup_tools(go: &Tool, zig: Option<&Tool>, tmp: &Path) -> Result<PathBuf> {
    let dest = tmp.join("tools");
    fs::create_dir_all(&dest)?;
    let mut paths = vec![dest.join("go/bin")];
    let name = format!("go{}.linux-amd64.tar.gz", go.version);
    let mut tools = vec![(format!("https://go.dev/dl/{name}"), name, &go.sha256)];
    if let Some(zig) = zig {
        let dir = format!("zig-x86_64-linux-{}", zig.version);
        paths.push(dest.join(&dir));
        tools.push((
            format!("https://ziglang.org/download/{}/{dir}.tar.xz", zig.version),
            format!("{dir}.tar.xz"),
            &zig.sha256,
        ));
    }
    for (url, name, sha) in tools {
        let archive = Path::new("tmp").join(&name);
        if !archive.exists() {
            let pending = tmp.join(&name);
            execute(
                Command::new("curl")
                    .args(["-fsSL", "--retry", "3", "--proto", "=https", "-o"])
                    .arg(&pending)
                    .arg(url),
                "tool download",
            )?;
            ensure!(
                verify::digest(&pending)? == *sha,
                "checksum mismatch: {name}"
            );
            fs::rename(pending, &archive)?;
        }
        ensure!(
            verify::digest(&archive)? == *sha,
            "checksum mismatch: {name}"
        );
        execute(
            Command::new("tar")
                .arg("-xf")
                .arg(&archive)
                .arg("-C")
                .arg(&dest),
            "extract toolchain",
        )?;
    }
    paths.extend(env::split_paths(
        &env::var_os("PATH").context("missing PATH")?,
    ));
    Ok(PathBuf::from(env::join_paths(paths)?))
}

pub(crate) fn run(mode: Mode, from: Option<&Path>, v: &Versions, id: &Commit) -> Result<PathBuf> {
    let root = env::current_dir()?;
    let key = format!(
        "{}-{}-{}",
        mode,
        &id.0[..12],
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
    );
    let tmp = root.join("tmp").join(&key);
    fs::create_dir_all(root.join("tmp"))?;
    fs::create_dir(&tmp)?;
    let stage = tmp.join("out");
    fs::create_dir(&stage)?;
    let core = sing_box::prepare(&tmp, &stage, from, v, id)?;
    let mut info = json!({"schema":1,"mode":mode,"commit":id.0,"target":BOARD,"versions":v,
 "sing_box_version":core.version,"elf_sha256":core.sha(),"tests":["go","static-arm64","qemu","proxy","gzip"]});
    if mode == Mode::Full {
        let images = firmware::prepare(&tmp, &core, v)?;
        info["zwrt_revision"] = json!(images.revision);
        info["zwrt_release"] = json!(images.release);
        info["images"] = images.export(&stage)?;
    }
    fs::write(
        stage.join("build-info.json"),
        serde_json::to_vec_pretty(&info)?,
    )?;
    fs::write(stage.join("SHA256SUMS"), verify::checksums(&stage, mode)?)?;
    verify::check(&stage, mode, id)?;
    let dist = Path::new("dist").join(&key);
    fs::create_dir_all("dist")?;
    fs::rename(&stage, &dist)?;
    Ok(dist.join("SHA256SUMS"))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn revisions_require_history_and_the_pinned_commit() {
        let sha = "c30d78536dc16669bb247e85bb5248e023d63c21";
        assert!(valid_revision("r39309-c30d78536d", sha));
        for rev in [
            "r0-c30d78536d",
            "r0+39309-c30d78536d",
            "r39309-deadbeef01",
            "unknown",
        ] {
            assert!(!valid_revision(rev, sha));
        }
    }

    #[test]
    fn base_files_history_is_available_without_lazy_fetch() -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir()?;
        let upstream = tmp.path().join("upstream");
        fs::create_dir_all(upstream.join("package/base-files"))?;
        fs::create_dir(upstream.join("scripts"))?;
        let git = || {
            let mut cmd = Command::new("git");
            cmd.current_dir(&upstream);
            cmd
        };
        execute(git().args(["init", "-q"]), "fixture")?;
        execute(
            git().args(["config", "uploadpack.allowFilter", "true"]),
            "filter",
        )?;
        let getver = upstream.join("scripts/getver.sh");
        fs::write(
            &getver,
            "#!/bin/sh\nprintf 'r2-'\ngit rev-parse --short HEAD\n",
        )?;
        fs::set_permissions(getver, fs::Permissions::from_mode(0o755))?;
        for version in ["old", "current"] {
            fs::write(upstream.join("package/base-files/Makefile"), version)?;
            execute(git().args(["add", "."]), "fixture add")?;
            execute(
                git().args([
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=test@example.invalid",
                    "commit",
                    "--no-gpg-sign",
                    "-qm",
                    version,
                ]),
                "fixture commit",
            )?;
        }
        let src = Source {
            repo: format!("file://{}", upstream.display()),
            commit: output(git().args(["rev-parse", "HEAD"]), "fixture HEAD")?,
        };
        let tree = tmp.path().join("zwrt");
        get(&src, &tree, None)?;
        zwrt_revision(&src, &tree)?;
        let count = output(
            Command::new("git")
                .current_dir(tree.join("package/base-files"))
                .env("GIT_ALLOW_PROTOCOL", "")
                .args(["rev-list", "--count", "HEAD", "."]),
            "offline base-files commit count",
        )?;
        assert_eq!(count, "2");
        Ok(())
    }

    #[test]
    #[ignore = "fetches the locked ZWRT tree and its commit history"]
    fn locked_zwrt_history() -> Result<()> {
        let src = Versions::read()?.zwrt;
        let tmp = tempfile::tempdir()?;
        let tree = tmp.path().join("zwrt");
        get(&src, &tree, None)?;
        let rev = zwrt_revision(&src, &tree)?;
        eprintln!("locked ZWRT revision: {rev}");
        Ok(())
    }

    #[test]
    fn fetch_recovers_and_stops_after_three_attempts() {
        let mut attempts = 0;
        let mut pauses = Vec::new();
        retry_fetch(
            || {
                attempts += 1;
                ensure!(attempts > 1, "connection lost");
                Ok(())
            },
            |s| pauses.push(s),
        )
        .unwrap();
        assert_eq!(attempts, 2);
        assert_eq!(pauses, [2]);
        attempts = 0;
        let result = retry_fetch(
            || {
                attempts += 1;
                bail!("unavailable")
            },
            |_| {},
        );
        assert!(result.is_err());
        assert_eq!(attempts, 3);
    }
    #[test]
    fn failed_commands() {
        assert!(execute(&mut Command::new("false"), "step").is_err());
        assert!(output(&mut Command::new("does-not-exist-zwrt"), "absent").is_err());
    }
}
