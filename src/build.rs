use super::*;
use crate::{firmware, sing_box};
use serde_json::json;
use std::os::fd::AsFd;
use std::{
    path::Path,
    process::Stdio,
    time::{SystemTime, UNIX_EPOCH},
};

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

pub(crate) fn setup_tools(v: &Versions, tmp: &Path) -> Result<PathBuf> {
    let go = format!("go{}.linux-amd64.tar.gz", v.go.version);
    let zig = format!("zig-x86_64-linux-{}", v.zig.version);
    let dest = tmp.join("tools");
    fs::create_dir_all(&dest)?;
    for (name, url, sha) in [
        (go.clone(), format!("https://go.dev/dl/{go}"), &v.go.sha256),
        (
            format!("{zig}.tar.xz"),
            format!(
                "https://ziglang.org/download/{}/{zig}.tar.xz",
                v.zig.version
            ),
            &v.zig.sha256,
        ),
    ] {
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
    let mut paths = vec![dest.join("go/bin"), dest.join(zig)];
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
 "elf_sha256":core.sha(),"tests":["go","static-arm64","qemu","proxy","gzip"]});
    if mode == Mode::Full {
        let images = firmware::prepare(&tmp, &core, v)?;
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
