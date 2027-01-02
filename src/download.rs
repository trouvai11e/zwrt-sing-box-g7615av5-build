use anyhow::{Result, bail};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

// Bash owns the isolated make job and its deadline. Do not rely on killing
// make alone: a child can keep writing dl/ after make has exited.
const SUPERVISE: &str = include_str!("../ci/supervise-download.sh");

pub(crate) fn run(tree: &Path, jobs: usize) -> Result<()> {
    let mut retries = 0;
    let result = attempts(tree, jobs, Duration::from_secs(900), &mut retries);
    if let Some(path) = std::env::var_os("GITHUB_STEP_SUMMARY")
        && let Err(err) = std::fs::OpenOptions::new()
            .append(true)
            .open(path)
            .and_then(|mut f| {
                writeln!(
                    f,
                    "| Download retries | {retries} | {} |",
                    if result.is_ok() { "OK" } else { "FAILED" }
                )
            })
    {
        eprintln!("Cannot write download summary: {err}");
    }
    result
}

fn attempts(tree: &Path, jobs: usize, limit: Duration, retries: &mut usize) -> Result<()> {
    for attempt in 1..=2 {
        *retries = attempt - 1;
        let parallel = if attempt == 1 { jobs } else { 1 };
        eprintln!("make download: attempt {attempt}/2, jobs={parallel}, limit={limit:?}");
        let mut command = Command::new("bash");
        command
            .current_dir(tree)
            .args(["-c", SUPERVISE, "download"])
            .arg((limit.as_millis() / 10).to_string())
            .arg(format!("-j{parallel}"))
            .env("CCACHE_MAXSIZE", "4GiB")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if attempt == 2 {
            command.arg("V=s");
        }
        let mut child = command.spawn()?;
        let mut transient = false;
        let mut permanent = false;
        let reader = BufReader::new(child.stdout.take().unwrap());
        for raw in reader.split(b'\n') {
            let raw = raw?;
            let line = String::from_utf8_lossy(&raw);
            let lower = line.to_ascii_lowercase();
            if [
                "hash mismatch",
                "checksum mismatch",
                "hash check failed",
                "configuration error",
                "permission denied",
                "no space left",
                "authentication failed",
                "does not match",
                "no rule to make target",
                "repository not found",
                "could not read username",
                "certificate verification failed",
            ]
            .iter()
            .any(|s| lower.contains(s))
            {
                permanent = true;
                eprintln!("download: integrity, configuration or local resource failure");
            }
            if [
                "curl: (28)",
                "curl: (6)",
                "curl: (7)",
                "temporary failure in name resolution",
                "connection timed out",
                "connection reset by peer",
            ]
            .iter()
            .any(|s| lower.contains(s))
            {
                transient = true;
                eprintln!("download: transient network error");
            }
            // Never relay arbitrary verbose commands, URLs or environment variables.
            let failure = line
                .trim()
                .strip_prefix("ERROR: ")
                .and_then(|s| s.split_whitespace().next());
            if let Some(task) = failure
                .or_else(|| line.strip_prefix("active task: "))
                .or_else(|| {
                    line.split_once(" -C ")
                        .and_then(|(_, rest)| rest.strip_suffix(" download"))
                })
                && ["tools/", "toolchain/", "package/", "target/", "feeds/"]
                    .iter()
                    .any(|path| task.starts_with(path))
                && task
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_+./-".contains(&c))
            {
                if failure.is_some() {
                    eprintln!("download failed: {task}");
                } else {
                    eprintln!("download: {task}");
                }
            }
            if let Some(name) = line.strip_prefix("active: ")
                && matches!(
                    name,
                    "make" | "git" | "curl" | "wget" | "perl" | "bash" | "sh" | "git-remote-http"
                )
            {
                eprintln!("download timeout: active {name}");
            }
        }
        let output = child.wait_with_output()?;
        let status = output.status;
        if status.success() {
            return Ok(());
        }
        let (reason, retry) = match (output.stderr.as_slice(), status.code()) {
            (b"make\n", Some(code)) => ("make failed", code < 124 && transient),
            (_, Some(124)) => ("timeout", true),
            (_, Some(125)) => ("cannot confirm process group cleanup", false),
            (_, Some(130)) => ("cancelled or terminated", false),
            _ => ("supervisor failed", false),
        };
        if attempt == 2 || permanent || !retry {
            bail!("download attempt {attempt}: {reason} ({status})");
        }
        eprintln!("download: {reason}, retrying with -j1 V=s");
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    fn supervisor(dir: &Path, script: &str) -> Result<Command> {
        let make = dir.join("make");
        fs::write(&make, format!("#!/bin/bash\n{script}\n"))?;
        fs::set_permissions(&make, fs::Permissions::from_mode(0o755))?;
        let mut cmd = Command::new("bash");
        cmd.current_dir(dir)
            .args(["-c", SUPERVISE, "download", "300"])
            .env("PATH", format!("{}:/usr/bin:/bin", dir.display()));
        Ok(cmd)
    }

    #[test]
    fn killing_supervisor_stops_download_writers() -> Result<()> {
        for during_cleanup in [false, true] {
            let dir = tempfile::tempdir()?;
            let script = "trap 'echo stopping' TERM\n(trap '' TERM; echo ready; sleep 1; touch leaked) & wait; wait";
            let mut child = supervisor(dir.path(), script)?
                .stdout(Stdio::piped())
                .spawn()?;
            let mut events = BufReader::new(child.stdout.take().unwrap()).lines();
            assert_eq!(events.next().transpose()?.as_deref(), Some("ready"));
            if during_cleanup {
                assert!(
                    Command::new("kill")
                        .arg("-TERM")
                        .arg(child.id().to_string())
                        .status()?
                        .success()
                );
                assert_eq!(events.next().transpose()?.as_deref(), Some("stopping"));
            }
            child.kill()?;
            child.wait()?;
            for line in events {
                line?;
            }
            assert!(
                !dir.path().join("leaked").exists(),
                "cleanup={during_cleanup}"
            );
        }
        Ok(())
    }

    #[test]
    fn killing_supervisor_after_make_exits_stops_download_writers() -> Result<()> {
        use std::{path::PathBuf, thread::sleep, time::Instant};

        let dir = tempfile::tempdir()?;
        let script = r#"
            printf '%s\n' "$$" > make.pid
            printf '%s\n' "$PPID" > guard.pid
            (echo ready; for _ in {1..100}; do
                if [[ -e release-writer ]]; then sleep 0.2; touch leaked; exit; fi
                sleep 0.05
            done) &
            for _ in {1..100}; do
                [[ ! -e exit-make ]] || exit 0
                sleep 0.05
            done
            exit 1
        "#;
        let mut child = supervisor(dir.path(), script)?
            .stdout(Stdio::piped())
            .spawn()?;
        let mut events = BufReader::new(child.stdout.take().unwrap()).lines();
        assert_eq!(events.next().transpose()?.as_deref(), Some("ready"));
        assert!(
            Command::new("kill")
                .args(["-STOP", &child.id().to_string()])
                .status()?
                .success()
        );
        let pid = |name| -> Result<PathBuf> {
            let id = fs::read_to_string(dir.path().join(name))?;
            Ok(Path::new("/proc").join(id.trim()))
        };
        let make = pid("make.pid")?;
        let guard = pid("guard.pid")?;
        fs::write(dir.path().join("exit-make"), [])?;
        let deadline = Instant::now() + Duration::from_secs(2);
        while (make.exists() || guard.exists()) && Instant::now() < deadline {
            sleep(Duration::from_millis(10));
        }
        let make_exited = !make.exists();
        child.kill()?;
        child.wait()?;
        fs::write(dir.path().join("release-writer"), [])?;
        for line in events {
            line?;
        }
        assert!(
            make_exited,
            "make was still running when the supervisor was killed"
        );
        assert!(
            !dir.path().join("leaked").exists(),
            "a descendant wrote after make and its supervisor exited"
        );
        Ok(())
    }

    #[test]
    fn killing_supervisor_during_process_scan_stops_download_writers() -> Result<()> {
        use std::{thread::sleep, time::Instant};

        let dir = tempfile::tempdir()?;
        let scanner = dir.path().join("ps");
        fs::write(
            &scanner,
            r#"#!/bin/bash
if [[ $* == '-eo pid=,pgid=,stat=' ]]; then
    touch scan-started
    for _ in {1..100}; do
        [[ ! -e release-scan ]] || break
        sleep 0.03
    done
fi
exec /usr/bin/ps "$@"
"#,
        )?;
        fs::set_permissions(&scanner, fs::Permissions::from_mode(0o755))?;
        let script = r#"
            (for _ in {1..100}; do
                if [[ -e release-writer ]]; then
                    sleep 0.2
                    touch leaked release-scan
                    exit
                fi
                sleep 0.03
            done) &
            exit 0
        "#;
        let mut child = supervisor(dir.path(), script)?
            .stdout(Stdio::piped())
            .spawn()?;
        let events = BufReader::new(child.stdout.take().unwrap()).lines();
        let scan = dir.path().join("scan-started");
        let deadline = Instant::now() + Duration::from_secs(2);
        while !scan.exists() && Instant::now() < deadline {
            sleep(Duration::from_millis(10));
        }
        child.kill()?;
        child.wait()?;
        fs::write(dir.path().join("release-writer"), [])?;
        for line in events {
            line?;
        }
        assert!(scan.exists(), "process scan did not start");
        assert!(
            !dir.path().join("leaked").exists(),
            "a descendant wrote while the process scan blocked cleanup"
        );
        Ok(())
    }

    #[test]
    fn make_failures_preserve_exit_codes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        for code in [2, 124, 125, 126, 127, 130, 137] {
            let output = supervisor(dir.path(), "exit \"$1\"")?
                .arg(code.to_string())
                .output()?;
            assert_eq!(output.status.code(), Some(code));
            assert_eq!(output.stderr, b"make\n");
        }
        Ok(())
    }

    #[test]
    fn make_exiting_with_live_descendants_is_a_cleanup_failure() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let output = supervisor(dir.path(), "sleep 10 & exit 0")?.output()?;
        assert_eq!(output.status.code(), Some(125));
        assert!(output.stderr.is_empty());
        Ok(())
    }

    fn exercise(recipe: &str, limit: Duration) -> Result<(bool, String)> {
        let dir = tempfile::tempdir()?;
        fs::write(
            dir.path().join("Makefile"),
            format!("download:\n\t@echo attempt-$(V) >> attempts; {recipe}\n"),
        )?;
        let mut retries = 0;
        let outcome = attempts(dir.path(), 4, limit, &mut retries);
        assert_eq!(
            fs::read_to_string(dir.path().join("attempts"))?
                .lines()
                .count(),
            retries + 1
        );
        Ok((
            outcome.is_ok(),
            fs::read_to_string(dir.path().join("attempts"))?,
        ))
    }

    #[test]
    fn first_failed_submake_stops_download() -> Result<()> {
        let task = concat!(
            "$(foreach dir,tools package,$(MAKE) $(dir)/download;)\n",
            "tools/download:\n\t@exit 1\n",
            "package/download:\n\t@true"
        );
        assert_eq!(
            exercise(task, Duration::from_secs(3))?,
            (false, "attempt-\n".into())
        );
        Ok(())
    }

    #[test]
    fn download_does_not_change_submake_shell_behavior() -> Result<()> {
        let task = "$(MAKE) tools/download\ntools/download:\n\t@false; true";
        assert_eq!(
            exercise(task, Duration::from_secs(3))?,
            (true, "attempt-\n".into())
        );
        Ok(())
    }

    #[test]
    fn transient_failure_retries_once() -> Result<()> {
        let task = "test '$(V)' = s || { echo 'curl: (28) Connection timed out' >&2; exit 1; }";
        assert_eq!(
            exercise(task, Duration::from_secs(3))?,
            (true, "attempt-\nattempt-s\n".into())
        );
        Ok(())
    }

    #[test]
    fn permanent_errors_do_not_retry() -> Result<()> {
        for task in [
            "exit 1",
            "echo 'curl: (28)'; echo 'Hash mismatch for file'; exit 1",
            "echo 'curl: (7)'; echo 'Hash of file does not match'; exit 1",
            "kill -TERM $$$$",
        ] {
            assert_eq!(
                exercise(task, Duration::from_secs(3))?,
                (false, "attempt-\n".into())
            );
        }
        Ok(())
    }

    #[test]
    fn repeated_timeout_is_fatal() -> Result<()> {
        assert_eq!(
            exercise("sleep 2", Duration::from_millis(250))?,
            (false, "attempt-\nattempt-s\n".into())
        );
        Ok(())
    }

    #[test]
    fn timeout_stops_descendant_before_retry() -> Result<()> {
        let task = concat!(
            "if test '$(V)' = s; then ",
            r#"test -s writer.pid && ! kill -0 "$$(cat writer.pid)" 2>/dev/null; "#,
            "else sleep 30 & echo $$! > writer.pid; wait; fi",
        );
        assert_eq!(
            exercise(task, Duration::from_secs(1))?,
            (true, "attempt-\nattempt-s\n".into())
        );
        Ok(())
    }
}
