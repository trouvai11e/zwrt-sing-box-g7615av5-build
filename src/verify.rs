use super::*;
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, io, path::Path};

pub(crate) fn digest(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}
fn files(mode: Mode) -> BTreeSet<&'static str> {
    let mut names = BTreeSet::from([CORE, "build-info.json"]);
    if mode == Mode::Full {
        names.extend(["config.buildinfo", "initramfs.itb", "sysupgrade.bin"]);
    }
    names
}
fn regular(dir: &Path, name: &str) -> Result<()> {
    let meta = fs::symlink_metadata(dir.join(name)).with_context(|| format!("missing {name}"))?;
    ensure!(meta.is_file(), "invalid file: {name}");
    ensure!(meta.len() > 0, "empty {name}");
    Ok(())
}
#[derive(Deserialize)]
struct Info {
    schema: u32,
    mode: Mode,
    target: String,
    commit: String,
}
pub(crate) fn checksums(dir: &Path, mode: Mode) -> Result<String> {
    let mut lines = String::new();
    for name in files(mode) {
        regular(dir, name)?;
        lines.push_str(&format!("{}  {name}\n", digest(&dir.join(name))?));
    }
    Ok(lines)
}
pub(crate) fn check(dir: &Path, mode: Mode, id: &Commit) -> Result<()> {
    ensure!(
        fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()),
        "invalid artifact directory"
    );
    for n in ["SHA256SUMS", "build-info.json"] {
        regular(dir, n)?;
        ensure!(
            dir.join(n).metadata()?.len() <= 1024 * 1024,
            "oversized {n}"
        );
    }
    let meta: Info = serde_json::from_reader(fs::File::open(dir.join("build-info.json"))?)
        .context("invalid build-info.json")?;
    ensure!(meta.schema == 1, "invalid schema");
    ensure!(meta.mode == mode, "mode mismatch");
    ensure!(meta.target == BOARD, "target mismatch");
    ensure!(meta.commit == id.0, "commit mismatch");
    let names = files(mode);
    for n in &names {
        regular(dir, n)?;
    }
    for item in fs::read_dir(dir)? {
        let n = item?
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("invalid filename"))?;
        ensure!(
            n == "SHA256SUMS" || names.contains(n.as_str()),
            "unexpected file: {n}"
        );
    }
    let manifest = fs::read_to_string(dir.join("SHA256SUMS")).context("invalid SHA256SUMS")?;
    let lines: Vec<_> = manifest.split_terminator('\n').collect();
    ensure!(
        manifest.ends_with('\n') && lines.len() == names.len(),
        "invalid SHA256SUMS"
    );
    for (line, name) in lines.iter().zip(&names) {
        ensure!(
            line.split_once("  ")
                .is_some_and(|(h, n)| hex(h, 64) && n == *name),
            "invalid SHA256SUMS"
        );
    }
    for (line, name) in lines.iter().zip(&names) {
        ensure!(
            line[..64] == digest(&dir.join(name))?,
            "checksum mismatch: {name}"
        );
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matching_checksums_do_not_authorize_wrong_commits_or_symlinks() -> Result<()> {
        let source = Path::new("spec/cases/14-full.in/out");
        let work = tempfile::tempdir()?;
        let dir = work.path().join("out");
        fs::create_dir(&dir)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            fs::copy(entry.path(), dir.join(entry.file_name()))?;
        }
        let fixture: toml::Table = toml::from_str(include_str!("../spec/cases/14-full.toml"))?;
        let id = Commit(fixture["env"]["add"]["GITHUB_SHA"].as_str().unwrap().into());
        check(&dir, Mode::Full, &id)?;
        let wrong = if id.0.starts_with('2') { "3" } else { "2" };
        assert!(check(&dir, Mode::Full, &Commit(wrong.repeat(40))).is_err());
        for name in ["SHA256SUMS", "build-info.json", CORE, "sysupgrade.bin"] {
            let file = dir.join(name);
            let outside = work.path().join(name);
            fs::rename(&file, &outside)?;
            std::os::unix::fs::symlink(&outside, &file)?;
            assert!(check(&dir, Mode::Full, &id).is_err(), "{name}");
            fs::remove_file(&file)?;
            fs::rename(outside, file)?;
        }
        check(&dir, Mode::Full, &id)
    }
}
