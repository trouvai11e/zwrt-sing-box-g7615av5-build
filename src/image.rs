use super::*;
use crate::{
    build::{execute, output},
    sing_box::VerifiedCore,
};
use std::{os::unix::fs::PermissionsExt, path::Path, process::Stdio};
const MIB: u64 = 1024 * 1024;
fn fit(f: &Path, tmp: &Path, rescue: bool) -> Result<()> {
    let property = |node: &str, key: &str| {
        output(
            Command::new("fdtget")
                .args(["-t", "s"])
                .arg(f)
                .args([node, key]),
            &format!("FIT {node}/{key}"),
        )
    };
    let default = property("/configurations", "default")?;
    let configs = output(
        Command::new("fdtget")
            .arg("-l")
            .arg(f)
            .arg("/configurations"),
        "FIT configurations",
    )?;
    ensure!(
        configs.lines().any(|s| s == default),
        "missing default FIT configuration"
    );
    let config = format!("/configurations/{default}");
    let linux = property(&config, "kernel")?;
    let dtb = property(&config, "fdt")?;
    let props = output(
        Command::new("fdtget").arg("-p").arg(f).arg(&config),
        "FIT configuration properties",
    )?;
    ensure!(
        props.lines().any(|s| s == "ramdisk") == rescue,
        "wrong FIT ramdisk selection"
    );
    let initrd = rescue.then(|| property(&config, "ramdisk")).transpose()?;
    let list = output(
        Command::new("fdtget").arg("-l").arg(f).arg("/images"),
        "FIT nodes",
    )?;
    let mut ram = None;
    let mut board = false;
    let mut kernel = false;
    for (index, name) in list.lines().enumerate() {
        let kind = property(&format!("/images/{name}"), "type")?;
        let path = tmp.join(format!("fit-{rescue}-{index}"));
        execute(
            Command::new("dumpimage")
                .args(["-T", "flat_dt", "-p", &index.to_string(), "-o"])
                .arg(&path)
                .arg(f),
            "FIT extraction",
        )?;
        ensure!(path.metadata()?.len() > 0, "empty FIT component");
        match kind.as_str() {
            "flat_dt" => {
                let compatible = output(
                    Command::new("fdtget").arg(&path).args(["/", "compatible"]),
                    "board DTB",
                )?;
                ensure!(
                    compatible.split_whitespace().any(|s| s == "zte,g7615av5"),
                    "wrong device tree"
                );
                board |= name == dtb;
            }
            "kernel" | "kernel_noload" => kernel |= name == linux,
            "ramdisk" if initrd.as_deref() == Some(name) => ram = Some(path),
            _ => bail!("unexpected FIT image: {kind}"),
        }
    }
    ensure!(kernel && board && ram.is_some() == rescue, "incomplete FIT");
    if let Some(ram) = ram {
        let cpio = tmp.join("rescue.cpio");
        let status = Command::new("xz")
            .arg("-dc")
            .arg(ram)
            .stdout(Stdio::from(fs::File::create_new(&cpio)?))
            .status()?;
        ensure!(status.success(), "rescue xz");
        let files = output(
            Command::new("cpio").arg("-it").arg("-F").arg(&cpio),
            "rescue listing",
        )?;
        for req in [
            "sbin/sysupgrade",
            "etc/uci-defaults/99-zte-onu-network",
            "bin/busybox",
            "etc/board.d/99-zz-g7615-wifi",
            "lib/wifi/g7615.sh",
        ] {
            ensure!(
                files.lines().any(|s| s.trim_start_matches("./") == req),
                "missing rescue {req}"
            );
        }
        for ban in [
            "sing-box-zxsec",
            "sing-box-dashboard",
            "/sb-native",
            "/sing-box",
            "etc/uci-defaults/99-zz-g7615",
            "/mihomo",
            "/sbin/fwupdate",
            "/init.d/prism",
        ] {
            ensure!(!files.contains(ban), "rescue contains {ban}");
        }
    }
    Ok(())
}
pub(crate) fn rescue(f: &Path, tmp: &Path) -> Result<()> {
    fit(f, tmp, true)?;
    let root = tmp.join("rescue-wireless");
    fs::create_dir(&root)?;
    execute(
        Command::new("cpio")
            .current_dir(&root)
            .args([
                "-id",
                "--no-absolute-filenames",
                "--no-preserve-owner",
                "-F",
            ])
            .arg(tmp.join("rescue.cpio").canonicalize()?)
            .args([
                "lib/*",
                "usr/lib/*",
                "usr/share/libubox/*",
                "sbin/uci",
                "sbin/wifi",
                "usr/bin/ucode",
                "usr/bin/jshn",
                "etc/board.d/*",
                "etc/hotplug.d/ieee80211/*",
            ]),
        "extract rescue wireless tools",
    )?;
    wireless(&root)
}
fn wireless(root: &Path) -> Result<()> {
    execute(
        Command::new("bash").arg("tests/wireless.sh").arg(root),
        "first-boot and preserved Wi-Fi settings",
    )
}
fn contains(dir: &Path, name: &str, needle: &str) -> Result<()> {
    ensure!(
        fs::read_to_string(dir.join(name))?.contains(needle),
        "missing {needle} in {name}"
    );
    Ok(())
}
fn system_release(text: &str, revision: &str) -> Result<String> {
    let field = |key: &str| {
        text.lines()
            .find_map(|s| s.strip_prefix(key)?.strip_suffix('\''))
    };
    ensure!(
        field("DISTRIB_REVISION='") == Some(revision),
        "firmware ZWRT revision mismatch"
    );
    let release = field("DISTRIB_RELEASE='")
        .filter(|s| !s.is_empty())
        .context("missing ZWRT release")?;
    ensure!(
        field("DISTRIB_DESCRIPTION='") == Some(format!("ZWRT {release} {revision}").as_str()),
        "firmware ZWRT description mismatch"
    );
    Ok(release.to_owned())
}

pub(crate) fn upgrade(
    f: &Path,
    tmp: &Path,
    tree: &Path,
    core: &VerifiedCore,
    ui: &Path,
    revision: &str,
) -> Result<String> {
    let meta = tmp.join("metadata.json");
    execute(
        Command::new(tree.join("staging_dir/host/bin/fwtool"))
            .arg("-i")
            .arg(&meta)
            .arg(f),
        "sysupgrade metadata",
    )?;
    let doc: serde_json::Value = serde_json::from_slice(&fs::read(meta)?)?;
    ensure!(
        doc["supported_devices"]
            .as_array()
            .is_some_and(|a| a.iter().any(|s| s == "zte,g7615av5")),
        "wrong supported_devices"
    );
    let mut parts = Vec::new();
    let entries = output(Command::new("tar").arg("-tf").arg(f), "upgrade tar")?;
    for kind in ["kernel", "root"] {
        let names: Vec<_> = entries
            .lines()
            .filter(|s| s.starts_with("sysupgrade-") && s.ends_with(&format!("/{kind}")))
            .collect();
        ensure!(names.len() == 1, "missing or duplicate {kind}");
        let path = tmp.join(kind);
        let status = Command::new("tar")
            .arg("-xOf")
            .arg(f)
            .arg(names[0])
            .stdout(Stdio::from(fs::File::create_new(&path)?))
            .status()?;
        ensure!(
            status.success() && path.metadata()?.len() > 0,
            "extract {kind}"
        );
        parts.push(path);
    }
    ensure!(parts[0].metadata()?.len() <= 16 * MIB, "oversized FIT");
    // Local conservative cap reserves 33 MiB of the shared 217 MiB partition.
    ensure!(
        parts[1].metadata()?.len() <= 184 * MIB,
        "insufficient UBI margin"
    );
    fit(&parts[0], tmp, false)?;
    let root = tmp.join("rootfs");
    console(&output(
        Command::new("unsquashfs")
            .env("LC_ALL", "C")
            .arg("-ll")
            .arg(&parts[1]),
        "console manifest",
    )?)?;
    execute(
        Command::new("unsquashfs")
            .args(["-no-progress", "-no-xattrs", "-excludes", "-d"])
            .arg(&root)
            .arg(&parts[1])
            .arg("dev/console"),
        "SquashFS",
    )?;
    for path in [
        "etc/init.d/prism",
        "usr/libexec/prism",
        "usr/sbin/fwupdate",
        "usr/libexec/rpcd/luci.fwupdate",
    ] {
        ensure!(
            !root.join(path).try_exists()?,
            "unwanted firmware component: {path}"
        );
    }
    let real = "/usr/libexec/sing-box-zxsec/sing-box";
    let bin = root.join(&real[1..]);
    ensure!(
        fs::read_link(root.join("usr/bin/sing-box"))? == Path::new(real),
        "core symlink"
    );
    ensure!(
        bin.symlink_metadata()?.is_file()
            && bin.metadata()?.permissions().mode() & 0o111 != 0
            && verify::digest(&bin)? == core.sha(),
        "embedded core mismatch"
    );
    let inventory = output(
        Command::new("find")
            .arg(&root)
            .args(["-type", "f", "-printf", "%P\\n"]),
        "root files",
    )?;
    nfqueue(&inventory)?;
    for name in inventory.lines() {
        let lower = name.to_ascii_lowercase();
        ensure!(
            !lower.contains("metacubexd")
                && !lower.contains("zashboard")
                && !lower.contains("yacd")
                && !lower.ends_with("/mihomo"),
            "legacy resource: {name}"
        );
        ensure!(
            !name.ends_with("/sing-box") || name == &real[1..],
            "duplicate core"
        );
    }
    for (name, needle) in [
        ("etc/init.d/sb-native", "profile.json"),
        ("etc/uci-defaults/99-zz-g7615", "hostname=Trouvai11e"),
        ("etc/uci-defaults/99-zz-g7615", "192.168.10.1"),
        ("etc/uci-defaults/99-zz-g7615", "lan1"),
    ] {
        contains(&root, name, needle)?;
    }
    wireless(&root)?;
    ensure!(
        root.join("etc/rc.d/S96sb-native").is_symlink(),
        "native service disabled"
    );
    ensure!(
        verify::digest(&ui.join("index.html"))?
            == verify::digest(&root.join("usr/share/sing-box-dashboard/index.html"))?,
        "dashboard mismatch"
    );
    let nnp = root.join("lib/firmware/nnp");
    let sums = fs::read_to_string(tree.join("package/firmware/zte/files/nnp/SHA256SUMS"))?;
    for p in ["zx279133/nnp.bin", "zx279133/nnp-eth.bin"] {
        let h = verify::digest(&nnp.join(p))?;
        ensure!(
            sums.lines().any(|s| s == format!("{h}  {p}")),
            "microcode mismatch {p}"
        );
    }
    ensure!(
        nnp.join("LICENSE.nnp-firmware").is_file(),
        "firmware license"
    );
    system_release(
        &fs::read_to_string(root.join("etc/openwrt_release"))?,
        revision,
    )
}
fn nfqueue(inventory: &str) -> Result<()> {
    let version = inventory
        .lines()
        .find_map(|path| {
            path.strip_prefix("lib/modules/")?
                .strip_suffix("/nft_queue.ko")
        })
        .context("missing nft_queue.ko")?;
    let queue = format!("lib/modules/{version}/nfnetlink_queue.ko");
    ensure!(
        inventory.lines().any(|path| path == queue),
        "missing {queue}"
    );
    Ok(())
}
// The manifest proves the console is a 5:1 character device. A non-root runner
// must not create device nodes. Other extraction failures remain fatal.
fn console(list: &str) -> Result<()> {
    let entries: Vec<_> = list
        .lines()
        .filter(|line| line.starts_with(['c', 'b']))
        .collect();
    ensure!(entries.len() == 1, "unexpected device list in SquashFS");
    let cols: Vec<_> = entries[0].split_whitespace().collect();
    ensure!(
        cols.len() >= 7
            && cols[0].starts_with('c')
            && cols[2] == "5,"
            && cols[3] == "1"
            && cols.last() == Some(&"squashfs-root/dev/console"),
        "invalid console device"
    );
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nfqueue_requires_both_modules_for_the_same_kernel() {
        let nft = "lib/modules/7.3.10/nft_queue.ko";
        let netlink = "lib/modules/7.3.10/nfnetlink_queue.ko";
        assert!(nfqueue(&format!("{netlink}\n{nft}\n")).is_ok());
        assert!(nfqueue(nft).is_err());
        assert!(nfqueue(netlink).is_err());
        assert!(nfqueue(&format!("{nft}\nlib/modules/7.3.9/nfnetlink_queue.ko")).is_err());
    }
    #[test]
    fn check_revision_and_luci_description() {
        let text = "DISTRIB_RELEASE='25.12-SNAPSHOT'\nDISTRIB_REVISION='r42-0123456789'\nDISTRIB_DESCRIPTION='ZWRT 25.12-SNAPSHOT r42-0123456789'\n";
        assert_eq!(
            system_release(text, "r42-0123456789").unwrap(),
            "25.12-SNAPSHOT"
        );
        for bad in [
            text.replacen("r42", "r0", 1),
            text.replace("SNAPSHOT r42", "SNAPSHOT r0"),
        ] {
            assert!(system_release(&bad, "r42-0123456789").is_err());
        }
    }
    #[test]
    fn fit_checks_default_references() -> Result<()> {
        let d = tempfile::tempdir()?;
        execute(
            Command::new("bash").arg("tests/fit.sh").arg(d.path()),
            "FIT fixture",
        )?;
        for rescue in [false, true] {
            let good = d
                .path()
                .join(if rescue { "rescue.itb" } else { "upgrade.itb" });
            fit(&good, tempfile::tempdir()?.path(), rescue)?;
            for (node, key, value) in [
                ("/configurations", "default", "absent"),
                ("/configurations", "default", "boot "),
                ("/configurations/boot", "kernel", "absent"),
                ("/configurations/boot", "kernel", "linux "),
                ("/configurations/boot", "fdt", "linux"),
                ("/configurations/boot", "ramdisk", "absent"),
            ] {
                let bad = d.path().join("broken.itb");
                fs::copy(&good, &bad)?;
                execute(
                    Command::new("fdtput")
                        .args(["-t", "s"])
                        .arg(&bad)
                        .args([node, key, value]),
                    "change FIT reference",
                )?;
                assert!(
                    fit(&bad, tempfile::tempdir()?.path(), rescue).is_err(),
                    "{key}={value}"
                );
            }
        }
        Ok(())
    }

    #[test]
    fn device_list() {
        let valid = "crw------- root/root 5,  1 2026-12-31 13:35 squashfs-root/dev/console";
        assert!(console(valid).is_ok());
        for bad in [
            String::new(),
            valid.replace("5,", "8,"),
            valid.replace("console", "tty"),
            format!("{valid}\n{valid}"),
        ] {
            assert!(console(&bad).is_err());
        }
    }
}
