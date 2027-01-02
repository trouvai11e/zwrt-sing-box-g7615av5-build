#![forbid(unsafe_code)]
#![deny(unused_must_use)]

mod build;
mod download;
mod firmware;
mod image;
mod sing_box;
mod verify;
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    env, fmt, fs,
    path::PathBuf,
    process::{Command, ExitCode},
};

const USAGE: &str =
    "usage: zwrt-build build sing-box | build full [--core-from DIR] | verify <sing-box|full> DIR";
const BOARD: &str = "zte_g7615av5";
const CORE: &str = "sing-box-linux-arm64-zxsec.gz";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Mode {
    SingBox,
    Full,
}
impl fmt::Display for Mode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::SingBox => "sing-box",
            Self::Full => "full",
        })
    }
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Source {
    repo: String,
    commit: String,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SingBox {
    #[serde(flatten)]
    source: Source,
    // Check the pin and handoff directory before reporting a missing version.
    #[serde(default)]
    version: String,
}
impl SingBox {
    fn check_tag(&self) -> Result<()> {
        build::execute(
            Command::new("node").args([
                "ci/upstream.cjs",
                "check",
                &self.version,
                &self.source.commit,
            ]),
            "sing-box release tag",
        )
    }

    fn build_version(&self, id: &Commit) -> String {
        format!("{}-zxsec-{}", self.version, &id.0[..12])
    }
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tool {
    version: String,
    sha256: String,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Versions {
    sing_box: SingBox,
    zwrt: Source,
    dashboard: Source,
    go: Tool,
    zig: Tool,
}

fn hex(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}
impl Versions {
    fn read() -> Result<Self> {
        let s = fs::read_to_string("versions.toml").context("missing versions.toml")?;
        let v: Self = toml::from_str(&s).context("invalid versions.toml")?;
        for (name, repo, src) in [
            ("sing_box", "SagerNet/sing-box", &v.sing_box.source),
            ("zwrt", "fxfall/ZWRT", &v.zwrt),
            ("dashboard", "SagerNet/sing-box-dashboard", &v.dashboard),
        ] {
            ensure!(hex(&src.commit, 40), "invalid {name}.commit");
            ensure!(
                src.repo == format!("https://github.com/{repo}.git"),
                "invalid {name}.repo"
            );
        }
        for tool in [&v.go, &v.zig] {
            ensure!(
                hex(&tool.sha256, 64)
                    && tool.version.split('.').count() == 3
                    && tool.version.split('.').all(|s| s.parse::<u16>().is_ok()),
                "invalid toolchain"
            );
        }
        Ok(v)
    }
}

struct Commit(String);
impl Commit {
    fn current() -> Result<Self> {
        // A temporary input directory may itself be nested in an unrelated clone.
        let git = if std::path::Path::new(".git").exists() {
            Some(build::output(
                Command::new("git").args(["rev-parse", "--verify", "HEAD"]),
                "build commit",
            )?)
        } else {
            None
        };
        let sha = env::var("GITHUB_SHA").ok();
        if let (Some(g), Some(s)) = (&git, &sha) {
            ensure!(g == s, "commit mismatch")
        }
        let id = sha.or(git).context("missing build commit")?;
        ensure!(hex(&id, 40), "invalid build commit");
        Ok(Self(id))
    }
}

#[derive(Debug, PartialEq)]
enum Action {
    Help,
    Build(Mode, Option<PathBuf>),
    Verify(Mode, PathBuf),
}
fn parse(args: &[&str]) -> Option<Action> {
    use Action::*;
    use Mode::*;
    Some(match args {
        ["--help"] => Help,
        ["build", "sing-box"] => Build(SingBox, None),
        ["build", "full"] => Build(Full, None),
        ["build", "full", "--core-from", dir] if valid_arg(dir) => Build(Full, Some(dir.into())),
        ["verify", "sing-box", dir] if valid_arg(dir) => Verify(SingBox, dir.into()),
        ["verify", "full", dir] if valid_arg(dir) => Verify(Full, dir.into()),
        _ => return None,
    })
}
fn valid_arg(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('-')
}
fn run(action: Action) -> Result<()> {
    match action {
        Action::Help => println!("{USAGE}"),
        Action::Verify(mode, path) => {
            verify::check(&path, mode, &Commit::current()?)?;
            println!("verified {mode} {}", path.join("SHA256SUMS").display());
        }
        Action::Build(mode, from) => {
            let v = Versions::read()?;
            if from.as_ref().is_some_and(|d| !d.is_dir()) {
                bail!("missing core directory")
            }
            ensure!(!v.sing_box.version.is_empty(), "missing sing_box.version");
            let id = Commit::current()?;
            let result = build::run(mode, from.as_deref(), &v, &id)?;
            println!("{}", result.display());
        }
    }
    Ok(())
}
fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    let Some(a) = parse(&args.iter().map(String::as_str).collect::<Vec<_>>()) else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };
    match run(a) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error: {err}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_build_accepts_one_optional_handoff_directory() {
        assert_eq!(
            parse(&["build", "full"]),
            Some(Action::Build(Mode::Full, None))
        );
        assert_eq!(
            parse(&["build", "full", "--core-from", "测试 路径"]),
            Some(Action::Build(Mode::Full, Some("测试 路径".into())))
        );
        for invalid in ["", "--skip-verify"] {
            assert!(parse(&["build", "full", "--core-from", invalid]).is_none());
        }
        assert!(parse(&["build", "full", "--core-from", "a", "--core-from", "b"]).is_none());
    }
    #[test]
    fn commit_requires_exactly_forty_lowercase_hex_digits() {
        assert!(hex(&"ab12".repeat(10), 40));
        assert!(!hex("main", 40));
        assert!(!hex(&"f".repeat(39), 40));
        assert!(!hex(&"f".repeat(41), 40));
        assert!(!hex(&"A".repeat(40), 40));
        assert!(!hex(&"g".repeat(40), 40));
    }

    #[test]
    fn reject_unknown_release_fields() -> Result<()> {
        let mut lock = toml::Value::try_from(Versions::read()?)?;
        lock["sing_box"]
            .as_table_mut()
            .unwrap()
            .insert("tag".into(), "main".into());
        assert!(lock.try_into::<Versions>().is_err());
        Ok(())
    }

    #[test]
    fn version_follows_lock_and_build_commit() -> Result<()> {
        let mut v = Versions::read()?;
        v.sing_box.version = "2.5.17".into();
        let metadata = serde_json::to_value(&v)?;
        assert_eq!(metadata["sing_box"]["commit"], v.sing_box.source.commit);
        assert_eq!(metadata["sing_box"]["version"], "2.5.17");
        assert_eq!(
            v.sing_box
                .build_version(&Commit("0123456789abcdef0123456789abcdef01234567".into())),
            "2.5.17-zxsec-0123456789ab"
        );
        Ok(())
    }

    #[test]
    #[ignore = "checks the pinned release tag on GitHub without downloading sources"]
    fn locked_sing_box_tag() -> Result<()> {
        Versions::read()?.sing_box.check_tag()
    }
}
