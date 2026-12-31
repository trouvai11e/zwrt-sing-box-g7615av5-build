use super::*;
use crate::{
    build::{execute, get, output},
    image,
    sing_box::VerifiedCore,
};
use std::{
    os::unix::fs::{PermissionsExt, symlink},
    path::Path,
};

pub(crate) struct Images {
    upgrade: PathBuf,
    rescue: PathBuf,
    config: PathBuf,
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
fn unique(dir: &Path, end: &str) -> Result<PathBuf> {
    let mut found = vec![];
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let s = name.to_string_lossy();
        if entry.file_type()?.is_file() && s.ends_with(end) {
            ensure!(s.contains("-zte_g7615av5-"), "unexpected target: {s}");
            found.push(entry.path());
        }
    }
    ensure!(found.len() == 1, "expected one {end}");
    Ok(found.remove(0))
}
fn overlay(src: &Path, dest: &Path) -> Result<()> {
    fs::create_dir_all(dest)?;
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
            fs::copy(item.path(), path)?;
        }
    }
    Ok(())
}
fn config(tree: &Path, normal: bool) -> Result<()> {
    let mut contents = fs::read_to_string("configs/g7615av5.config")?;
    if !normal {
        contents = contents.replace(
            "CONFIG_PACKAGE_luci-app-prism=y",
            "# CONFIG_PACKAGE_luci-app-prism is not set",
        );
    }
    fs::write(tree.join(".config"), contents)?;
    execute(
        Command::new("make").current_dir(tree).arg("defconfig"),
        "defconfig",
    )?;
    let cfg = fs::read_to_string(tree.join(".config"))?;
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
    ensure!(
        cfg.contains("CONFIG_PACKAGE_luci-app-prism=y") == normal,
        "unexpected Prism selection"
    );
    Ok(())
}
pub(crate) fn prepare(tmp: &Path, core: &VerifiedCore, v: &Versions) -> Result<Images> {
    let tree = tmp.join("zwrt");
    get(&v.zwrt, &tree, None)?;
    let dl = env::current_dir()?.join("tmp/dl");
    fs::create_dir_all(&dl)?;
    symlink(&dl, tree.join("dl"))?;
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
            .current_dir(&tree)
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
            .current_dir(&tree)
            .args(["install", "-a"]),
        "feeds install",
    )?;
    let bin = tree.join("bin/targets/zte/zx279133");
    let make = |target: &str| {
        execute(
            Command::new("make")
                .current_dir(&tree)
                .args(["-j4", target]),
            target,
        )
    };
    config(&tree, false)?;
    make("download")?;
    make("world")?;
    let rescue = tmp.join("zte_g7615av5-initramfs.itb");
    fs::copy(unique(&bin, "-initramfs.itb")?, &rescue)?;
    image::rescue(&rescue, tmp)?;
    // Keep a separate upstream recovery image before applying the normal rootfs.
    let patch = env::current_dir()?.join("patches/zwrt/0001-prism.patch");
    execute(
        Command::new("git")
            .current_dir(&tree)
            .args(["apply", "--index"])
            .arg(patch),
        "Prism patch",
    )?;
    let ui = tmp.join("dashboard");
    get(&v.dashboard, &ui, None)?;
    execute(
        Command::new("sh")
            .arg("tests/dashboard.sh")
            .arg(core.bin())
            .arg(&ui),
        "native Dashboard and API",
    )?;
    let files = tree.join("files");
    overlay(Path::new("files"), &files)?;
    overlay(&ui, &files.join("usr/share/sing-box-dashboard"))?;
    let actual = files.join("usr/libexec/sing-box-zxsec/sing-box");
    fs::create_dir_all(actual.parent().context("core path")?)?;
    fs::copy(core.bin(), &actual)?;
    fs::set_permissions(&actual, fs::Permissions::from_mode(0o755))?;
    fs::create_dir_all(files.join("usr/bin"))?;
    symlink(
        "/usr/libexec/sing-box-zxsec/sing-box",
        files.join("usr/bin/sing-box"),
    )?;
    config(&tree, true)?;
    make("download")?;
    make("world")?;
    let upgrade = unique(&bin, "-squashfs-sysupgrade.bin")?;
    image::upgrade(&upgrade, tmp, &tree, core, &ui)?;
    let config = bin.join("config.buildinfo");
    ensure!(
        fs::read_to_string(&config)?.contains("CONFIG_TARGET_zte_zx279133_DEVICE_zte_g7615av5=y"),
        "wrong config.buildinfo"
    );
    Ok(Images {
        upgrade,
        rescue,
        config,
    })
}
