use super::*;
use crate::build::{execute, get, output};
use std::{os::unix::fs::PermissionsExt, path::Path, process::Stdio};

pub(crate) struct VerifiedCore {
    bin: PathBuf,
    sha: String,
    pub(crate) version: String,
}
impl VerifiedCore {
    pub(crate) fn bin(&self) -> &Path {
        &self.bin
    }
    pub(crate) fn sha(&self) -> &str {
        &self.sha
    }
}
fn gzip(src: &Path, dst: &Path, extract: bool) -> Result<()> {
    let mut cmd = Command::new("gzip");
    cmd.arg(if extract { "-dc" } else { "-n9c" })
        .arg("--")
        .arg(src);
    let status = cmd
        .stdout(Stdio::from(fs::File::create_new(dst)?))
        .status()?;
    ensure!(status.success() && dst.metadata()?.len() > 0, "gzip failed");
    Ok(())
}
fn apply_patches(src: &Path) -> Result<()> {
    let folder = "patches/sing-box";
    let mut entries = fs::read_dir(folder)?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|e| e.file_name());
    ensure!(!entries.is_empty(), "missing patches: {folder}");
    for entry in entries {
        ensure!(
            entry.file_type()?.is_file() && entry.path().extension().is_some_and(|s| s == "patch"),
            "unexpected patch entry"
        );
        execute(
            Command::new("git")
                .current_dir(src)
                .args(["apply", "--index", "--whitespace=nowarn"])
                .arg(entry.path().canonicalize()?),
            &format!("apply {}", entry.file_name().display()),
        )?;
    }
    Ok(())
}

pub(crate) fn prepare(
    tmp: &Path,
    out: &Path,
    from: Option<&Path>,
    v: &Versions,
    id: &Commit,
) -> Result<VerifiedCore> {
    let src = tmp.join("sing-box");
    let bin = tmp.join("sing-box-zxsec");
    let gz = out.join(CORE);
    let version = v.sing_box.build_version(id);
    if let Some(dir) = from {
        verify::check(dir, Mode::SingBox, id)?;
        let metadata: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("build-info.json"))?)?;
        ensure!(
            metadata["versions"] == serde_json::to_value(v)?,
            "upstream mismatch"
        );
        ensure!(
            metadata["sing_box_version"] == version,
            "core version mismatch"
        );
        fs::copy(dir.join(CORE), &gz)?;
        gzip(&gz, &bin, true)?;
        ensure!(
            metadata["elf_sha256"] == verify::digest(&bin)?,
            "uncompressed core mismatch"
        );
    }
    v.sing_box.check_tag()?;
    let path = build::setup_tools(&v.go, from.is_none().then_some(&v.zig), tmp)?;
    let go = || {
        let mut cmd = Command::new("go");
        cmd.env("PATH", &path)
            .env("GOTOOLCHAIN", "local")
            .env("GOENV", "off")
            .env("GOWORK", "off")
            .env("GOFLAGS", "");
        cmd
    };
    ensure!(
        output(go().arg("version"), "go version")?.contains(&format!("go{} ", v.go.version)),
        "Go version mismatch"
    );
    let tags = include_str!("../configs/tags").trim();
    let elf = tmp.join("unpacked");
    if from.is_none() {
        ensure!(
            output(
                Command::new("zig").env("PATH", &path).arg("version"),
                "zig version"
            )? == v.zig.version,
            "Zig version mismatch"
        );
        get(&v.sing_box.source, &src)?;
        apply_patches(&src)?;
        ensure!(
            format!(
                "{},with_musl",
                fs::read_to_string(src.join("release/DEFAULT_BUILD_TAGS"))?.trim()
            ) == tags,
            "upstream tags changed"
        );
        execute(
            go().current_dir(src.join("third_party/go-zx279133-sec"))
                .args(["test", "-mod=readonly", "./..."]),
            "device tests",
        )?;
        execute(
            go().current_dir(&src).args([
                "test",
                "-p",
                "3",
                "-mod=readonly",
                "-tags",
                "with_utls,with_clash_api,badlinkname,tfogo_checklinkname0",
                "-ldflags",
                "-checklinkname=0",
                "./common/zxsec",
                "./common/ktls",
                "./common/tls",
                "./protocol/tun",
                "./protocol/vmess",
                "./experimental/clashapi",
            ]),
            "Go tests",
        )?;
        let flags = format!(
            "{} -s -w -buildid= -X github.com/sagernet/sing-box/constant.Version={version}",
            fs::read_to_string(src.join("release/LDFLAGS"))?.trim()
        );
        execute(
            go().current_dir(&src)
                .envs([
                    ("GOOS", "linux"),
                    ("GOARCH", "arm64"),
                    ("GOARM64", "v8.0"),
                    ("CGO_ENABLED", "1"),
                    ("CC", "zig cc -target aarch64-linux-musl"),
                    ("CXX", "zig c++ -target aarch64-linux-musl"),
                ])
                .args([
                    "build",
                    "-p",
                    "4",
                    "-trimpath",
                    "-buildvcs=false",
                    "-mod=readonly",
                    "-tags",
                    tags,
                    "-ldflags",
                    &flags,
                    "-o",
                ])
                .arg(&bin)
                .arg("./cmd/sing-box"),
            "cross compile",
        )?;
        gzip(&bin, &gz, false)?;
    }
    gzip(&gz, &elf, true)?;
    let sha = verify::digest(&bin)?;
    ensure!(verify::digest(&elf)? == sha, "gzip round trip failed");
    fs::set_permissions(&bin, fs::Permissions::from_mode(0o755))?;
    let readelf = output(
        Command::new("readelf")
            .env("LC_ALL", "C")
            .args(["-Whld"])
            .arg(&bin),
        "ELF",
    )?;
    ensure!(
        readelf.contains("AArch64") && !readelf.contains("INTERP") && !readelf.contains("(NEEDED)"),
        "expected static AArch64"
    );
    let meta = output(go().args(["version", "-m"]).arg(&bin), "Go metadata")?;
    for required in [
        &format!("-tags={tags}"),
        "cronet-go/lib/linux_arm64_musl",
        "zte/zx279133sec",
        "GOARCH=arm64",
        "CGO_ENABLED=1",
    ] {
        ensure!(meta.contains(required), "missing {required}");
    }
    let got = output(
        Command::new("qemu-aarch64").arg(&bin).arg("version"),
        "QEMU version",
    )?;
    ensure!(
        got.lines()
            .any(|line| line == format!("sing-box version {version}")),
        "unexpected version"
    );
    execute(
        Command::new("sh").arg("tests/test-check-zxsec.sh"),
        "counter tests",
    )?;
    execute(
        Command::new("timeout")
            .args(["90", "sh", "tests/smoke-zxsec.sh"])
            .arg(&bin)
            .arg(&version),
        "ARM64 smoke tests",
    )?;
    execute(
        Command::new("qemu-aarch64")
            .arg(&bin)
            .args(["check", "-c", "tests/native.json"]),
        "native feature checks",
    )?;
    Ok(VerifiedCore { bin, sha, version })
}
