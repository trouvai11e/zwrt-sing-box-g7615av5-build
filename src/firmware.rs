use super::*;
use crate::{
    build::{execute, get, output, phase},
    download, image,
    sing_box::VerifiedCore,
};
use std::{
    io::{self, BufRead, BufReader},
    os::unix::fs::{PermissionsExt, symlink},
    path::Path,
    process::Stdio,
};

pub(crate) struct Images {
    upgrade: PathBuf,
    rescue: PathBuf,
    config: PathBuf,
    pub(crate) revision: String,
    pub(crate) release: String,
}
impl Images {
    pub(crate) fn export(self, out: &Path) -> Result<serde_json::Value> {
        let mut info = serde_json::Map::new();
        for (src, name) in [
            (self.upgrade, "sysupgrade.bin"),
            (self.rescue, "initramfs.itb"),
            (self.config, "config.buildinfo"),
        ] {
            let bytes = fs::copy(&src, out.join(name))?;
            ensure!(bytes > 0, "empty {name}");
            info.insert(
                name.into(),
                serde_json::json!({"source":src.file_name(),"bytes":bytes}),
            );
        }
        Ok(info.into())
    }
}
fn matches_board(name: &str, suffix: &str) -> bool {
    name.strip_suffix(suffix)
        .is_some_and(|prefix| prefix.ends_with("-zte_g7615av5"))
}

fn unique(dir: &Path, end: &str) -> Result<PathBuf> {
    let mut found = vec![];
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let s = name.to_string_lossy();
        if entry.file_type()?.is_file() && s.ends_with(end) {
            ensure!(matches_board(&s, end), "unexpected target: {s}");
            found.push(entry.path());
        }
    }
    ensure!(found.len() == 1, "expected one {end}");
    Ok(found.remove(0))
}
fn overlay(src: &Path, dest: &Path) -> Result<()> {
    if let Ok(meta) = fs::symlink_metadata(dest) {
        ensure!(
            meta.is_dir(),
            "overlay directory conflict: {}",
            dest.display()
        );
    } else {
        fs::create_dir(dest)?;
    }
    for item in fs::read_dir(src)? {
        let item = item?;
        if item.file_name() == ".git" {
            continue;
        }
        let path = dest.join(item.file_name());
        if item.file_type()?.is_dir() {
            overlay(&item.path(), &path)?;
        } else {
            ensure!(item.file_type()?.is_file(), "unexpected overlay file");
            ensure!(
                fs::symlink_metadata(&path).is_err(),
                "overlay would replace {}",
                path.display()
            );
            fs::copy(item.path(), path)?;
        }
    }
    Ok(())
}
fn config(tree: &Path, normal: bool) -> Result<()> {
    let mut contents = fs::read_to_string("configs/g7615av5.config")?;
    if !normal {
        let (base, _) = contents
            .split_once("\n# @sysupgrade\n")
            .context("missing rescue configuration boundary")?;
        contents = base.to_owned();
    }
    fs::write(tree.join(".config"), &contents)?;
    execute(
        Command::new("make").current_dir(tree).arg("defconfig"),
        "defconfig",
    )?;
    let cfg = fs::read_to_string(tree.join(".config"))?;
    for key in contents
        .lines()
        .filter(|s| s.starts_with("CONFIG_") && s.ends_with("=y"))
    {
        ensure!(cfg.lines().any(|s| s == key), "defconfig dropped {key}");
    }
    let devices: Vec<_> = cfg
        .lines()
        .filter(|s| s.starts_with("CONFIG_TARGET_") && s.contains("_DEVICE_") && s.ends_with("=y"))
        .collect();
    ensure!(
        devices == ["CONFIG_TARGET_zte_zx279133_DEVICE_zte_g7615av5=y"],
        "wrong board selection: {devices:?}"
    );
    for key in [
        "CONFIG_PACKAGE_kmod-tun=y",
        "CONFIG_PACKAGE_firewall4=y",
        "CONFIG_PACKAGE_kmod-nft-tproxy=y",
        "CONFIG_PACKAGE_kmod-nft-socket=y",
        "CONFIG_TARGET_ROOTFS_INITRAMFS_SEPARATE=y",
    ] {
        ensure!(cfg.lines().any(|s| s == key), "missing {key}");
    }
    for pkg in [
        "luci-app-prism",
        "fwupdate",
        "luci-app-fwupdate",
        "sing-box",
        "mihomo",
    ] {
        let selected = format!("CONFIG_PACKAGE_{pkg}=y");
        ensure!(
            !cfg.lines().any(|line| line == selected),
            "unexpected package {pkg}"
        );
    }
    Ok(())
}
fn feeds(tree: &Path) -> Result<()> {
    let cache = env::current_dir()?.join("tmp/ccache");
    fs::create_dir_all(&cache)?;
    symlink(cache, tree.join(".ccache"))?;
    let feedfile = fs::read_to_string(tree.join("feeds.conf.default"))?;
    let feeds: Vec<_> = feedfile.lines().filter(|s| s.starts_with("src-")).collect();
    ensure!(
        feeds.len() == 4
            && feeds.iter().all(|s| s
                .split_once('^')
                .is_some_and(|(url, id)| url.contains(" https://github.com/") && hex(id, 40))),
        "unlocked feeds"
    );
    execute(
        Command::new("./scripts/feeds")
            .current_dir(tree)
            .args(["update", "-a"]),
        "feeds update",
    )?;
    for line in feeds {
        let name = line.split_whitespace().nth(1).context("feed name")?;
        let id = output(
            Command::new("git")
                .current_dir(tree.join("feeds").join(name))
                .args(["rev-parse", "HEAD"]),
            "feed revision",
        )?;
        ensure!(line.ends_with(&id), "unverified feed {name}");
    }
    execute(
        Command::new("./scripts/feeds")
            .current_dir(tree)
            .args(["install", "-a"]),
        "feeds install",
    )
}

fn customize(tree: &Path, ui: &Path, core: &VerifiedCore) -> Result<()> {
    execute(
        Command::new("sh")
            .arg("tests/dashboard.sh")
            .arg(core.bin())
            .arg(ui)
            .arg(&core.version),
        "native Dashboard and API",
    )?;
    add_native_files(&tree.join("files"), ui, core.bin())
}

fn add_native_files(files: &Path, ui: &Path, core: &Path) -> Result<()> {
    overlay(Path::new("files"), files)?;
    fs::create_dir_all(files.join("usr/share"))?;
    overlay(ui, &files.join("usr/share/sing-box-dashboard"))?;
    let actual = files.join("usr/libexec/sing-box-zxsec/sing-box");
    fs::create_dir_all(actual.parent().context("core path")?)?;
    ensure!(!actual.try_exists()?, "duplicate embedded core");
    fs::copy(core, &actual)?;
    fs::set_permissions(&actual, fs::Permissions::from_mode(0o755))?;
    fs::create_dir_all(files.join("usr/bin"))?;
    symlink(
        "/usr/libexec/sing-box-zxsec/sing-box",
        files.join("usr/bin/sing-box"),
    )?;
    Ok(())
}

fn jobs() -> usize {
    let cpus = std::thread::available_parallelism().map_or(1, usize::from);
    let available_kib = fs::read_to_string("/proc/meminfo").ok().and_then(|mem| {
        mem.lines().find_map(|line| {
            line.strip_prefix("MemAvailable:")?
                .split_whitespace()
                .next()?
                .parse::<usize>()
                .ok()
        })
    });
    // Keep at least 1 GiB of available memory per concurrent job on small hosts.
    available_kib.map_or(cpus, |kib| cpus.min((kib / 1_048_576).max(1)))
}

fn compile(tree: &Path, jobs: usize) -> Result<()> {
    // Keep both streams in order, including the first error from a parallel build.
    let (reader, writer) = io::pipe()?;
    let mut child = Command::new("make")
        .current_dir(tree)
        .env("CCACHE_MAXSIZE", "4GiB")
        .arg(format!("-j{jobs}"))
        .arg("world")
        .stdin(Stdio::null())
        .stdout(writer.try_clone()?)
        .stderr(writer)
        .spawn()
        .context("start make world")?;
    for line in BufReader::new(reader).split(b'\n') {
        let bytes = line?;
        let line = String::from_utf8_lossy(&bytes);
        eprintln!("{}", compile_log(&line));
    }
    let status = child.wait()?;
    ensure!(status.success(), "make -j{jobs} world: {status}");
    Ok(())
}

fn compile_log(line: &str) -> &str {
    let lower = line.to_ascii_lowercase();
    if lower.trim_start().starts_with("::")
        || [
            "://",
            "authorization:",
            "token=",
            "secret=",
            "password=",
            "api_key=",
            "github_pat_",
            "ghp_",
        ]
        .iter()
        .any(|s| lower.contains(s))
    {
        "[redacted build output]"
    } else {
        line
    }
}

fn check_upstream(tree: &Path) -> Result<()> {
    execute(
        Command::new("git").current_dir(tree).args([
            "diff",
            "--exit-code",
            "--name-only",
            "HEAD",
            "--",
        ]),
        "ZWRT tracked files changed",
    )
}

fn round(tree: &Path, normal: bool, jobs: usize) -> Result<()> {
    let name = if normal { "sysupgrade" } else { "rescue" };
    phase(&format!("Configure {name}"), || config(tree, normal))?;
    check_upstream(tree)?;
    phase(&format!("Download {name} sources"), || {
        download::run(tree, jobs)
    })?;
    check_upstream(tree)?;
    phase(&format!("Compile {name}"), || compile(tree, jobs))?;
    check_upstream(tree)
}

pub(crate) fn prepare(tmp: &Path, core: &VerifiedCore, v: &Versions) -> Result<Images> {
    let ui = tmp.join("dashboard");
    let tree = tmp.join("zwrt");
    let revision = phase("Fetch locked sources", || {
        get(&v.dashboard, &ui)?;
        get(&v.zwrt, &tree)?;
        build::zwrt_revision(&v.zwrt, &tree)
    })?;
    phase("Prepare unmodified ZWRT and wireless defaults", || {
        ensure!(
            !tree.join(".config").try_exists()?,
            "existing upstream .config"
        );
        let files = tree.join("files");
        fs::create_dir(&files).context("expected a new ZWRT files directory")?;
        overlay(Path::new("common-files"), &files)?;
        check_upstream(&tree)
    })?;
    phase("Update and verify feeds", || feeds(&tree))?;
    check_upstream(&tree)?;
    let bin = tree.join("bin/targets/zte/zx279133");
    let jobs = jobs();
    eprintln!("ZWRT make jobs: {jobs}");
    round(&tree, false, jobs)?;
    let rescue = tmp.join("zte_g7615av5-initramfs.itb");
    phase("Verify rescue image", || {
        fs::copy(unique(&bin, "-initramfs.itb")?, &rescue)?;
        image::rescue(&rescue, tmp)
    })?;
    phase("Add native sing-box and firmware defaults", || {
        customize(&tree, &ui, core)
    })?;
    check_upstream(&tree)?;
    round(&tree, true, jobs)?;
    phase("Verify sysupgrade image", || {
        let upgrade = unique(&bin, "-squashfs-sysupgrade.bin")?;
        let release = image::upgrade(&upgrade, tmp, &tree, core, &ui, &revision)?;
        let manifest = fs::read_to_string(unique(&bin, ".manifest")?)?;
        for line in fs::read_to_string("configs/g7615av5.config")?.lines() {
            if let Some(name) = line
                .strip_prefix("CONFIG_PACKAGE_")
                .and_then(|l| l.strip_suffix("=y"))
            {
                ensure!(
                    manifest
                        .lines()
                        .any(|row| row.split_whitespace().next() == Some(name)),
                    "firmware manifest missing {name}"
                );
            }
        }
        let config = bin.join("config.buildinfo");
        ensure!(
            fs::read_to_string(&config)?
                .contains("CONFIG_TARGET_zte_zx279133_DEVICE_zte_g7615av5=y"),
            "wrong config.buildinfo"
        );
        Ok(Images {
            upgrade,
            rescue,
            config,
            revision,
            release,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_files_only_enter_the_upgrade_image() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let files = dir.path().join("files");
        let ui = dir.path().join("dashboard");
        let core = dir.path().join("core");
        fs::create_dir(&ui)?;
        fs::write(ui.join("index.html"), "offline")?;
        fs::write(&core, "test core")?;
        overlay(Path::new("common-files"), &files)?;
        assert!(files.join("lib/wifi/g7615.sh").is_file());
        assert!(files.join("etc/board.d/99-zz-g7615-wifi").is_file());
        assert!(fs::symlink_metadata(files.join("usr/bin/sing-box")).is_err());
        assert!(!files.join("usr/libexec/sing-box-zxsec/sing-box").exists());
        assert!(!files.join("usr/share/sing-box-dashboard").exists());
        assert!(!files.join("etc/init.d/sb-native").exists());
        assert!(!files.join("etc/uci-defaults/99-zz-g7615").exists());
        add_native_files(&files, &ui, &core)?;
        let target = fs::read_link(files.join("usr/bin/sing-box"))?;
        let bin = files.join(target.strip_prefix("/")?);
        assert_eq!(fs::read(&bin)?, b"test core");
        assert_ne!(fs::metadata(bin)?.permissions().mode() & 0o111, 0);
        assert_eq!(
            fs::read(files.join("usr/share/sing-box-dashboard/index.html"))?,
            b"offline"
        );
        assert!(files.join("etc/init.d/sb-native").is_file());
        assert!(files.join("lib/wifi/g7615.sh").is_file());
        Ok(())
    }

    #[test]
    fn overlays_only_add_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let src = dir.path().join("src");
        let dest = dir.path().join("files");
        fs::create_dir_all(src.join("etc"))?;
        fs::write(src.join("etc/test"), "new")?;
        overlay(&src, &dest)?;
        fs::write(src.join("etc/test"), "replacement")?;
        assert!(overlay(&src, &dest).is_err());
        assert_eq!(fs::read_to_string(dest.join("etc/test"))?, "new");
        let outside = dir.path().join("outside");
        fs::create_dir(&outside)?;
        symlink(&outside, dir.path().join("link"))?;
        assert!(overlay(&src, &dir.path().join("link")).is_err());
        assert!(!outside.join("etc").exists());
        Ok(())
    }

    #[test]
    fn upstream_changes_are_detected_even_if_staged() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let tree = dir.path();
        let git =
            |args: &[&str]| execute(Command::new("git").current_dir(tree).args(args), "fixture");
        git(&["init", "-q"])?;
        fs::write(tree.join("Makefile"), "original")?;
        git(&["add", "Makefile"])?;
        git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "fixture",
        ])?;
        fs::write(tree.join(".config"), "generated")?;
        check_upstream(tree)?;
        fs::write(tree.join("Makefile"), "edited")?;
        assert!(check_upstream(tree).is_err());
        git(&["add", "Makefile"])?;
        assert!(check_upstream(tree).is_err());
        Ok(())
    }

    #[test]
    fn diagnostics_keep_errors_and_hide_credentials() {
        let error = "make: *** [package/kernel/compile] Error 2";
        assert_eq!(compile_log(error), error);
        for line in [
            "git fetch https://user:secret@host",
            "TOKEN=secret",
            "Authorization: Bearer secret",
            "::warning::secret",
        ] {
            assert!(!compile_log(line).contains("secret"));
        }
    }

    #[test]
    fn first_world_failure_is_final() -> Result<()> {
        for jobs in [1, 3] {
            let dir = tempfile::tempdir()?;
            fs::write(
                dir.path().join("Makefile"),
                "world:\n\t@echo world >> calls\n\t@exit 17\n",
            )?;
            assert!(compile(dir.path(), jobs).is_err());
            assert_eq!(fs::read_to_string(dir.path().join("calls"))?, "world\n");
        }
        Ok(())
    }

    #[test]
    fn board_must_immediately_precede_the_artifact_suffix() {
        for suffix in [".manifest", "-initramfs.itb", "-squashfs-sysupgrade.bin"] {
            for (model, expected) in [
                ("zte_g7615av5", true),
                ("zte_g7615av5-nowifi", false),
                ("zte_g7615av50", false),
                ("zte_f7005mv3", false),
            ] {
                let name = format!("zwrt-zte-zx279133-{model}{suffix}");
                assert_eq!(matches_board(&name, suffix), expected, "{name}");
            }
        }
    }
}
