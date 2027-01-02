use super::*;
use std::{collections::BTreeMap, io::Write, path::Path};

pub(crate) struct Archives(BTreeMap<String, String>);

// Let GNU Make expand package variables. Never infer an expected hash from a cached file.
pub(crate) fn collect(tree: &Path, run: impl FnOnce() -> Result<()>) -> Result<Archives> {
    let patch = env::current_dir()?.join("ci/download.patch");
    let list = tree.join(".zwrt-sources");
    fs::write(&list, "")?;
    let apply = |flag: &str| {
        build::execute(
            Command::new("git")
                .current_dir(tree)
                .args(["apply", flag])
                .arg(&patch),
            "download rules",
        )
    };
    apply("--whitespace=nowarn")?;
    let result = run();
    let restore = apply("--reverse");
    result?;
    restore?;
    let records = fs::read_to_string(&list)?;
    fs::remove_file(list)?;
    verified(&tree.join("dl"), &records)
}

// Stage outside the live dl directory. The save step requires an explicit output
// written only after every copied file has passed verification.
pub(crate) fn stage(tree: &Path, records: &Archives, reason: &str) -> Result<()> {
    if env::var("ZWRT_STAGE_SOURCES").as_deref() != Ok("true") {
        return Ok(());
    }
    let count = snapshot(&tree.join("dl"), records, Path::new("tmp/verified-dl"))?;
    if count > 0 {
        let path = env::var_os("GITHUB_OUTPUT").context("missing step outputs")?;
        let mut output = fs::OpenOptions::new().append(true).open(path)?;
        writeln!(output, "sources={reason}\narchives={count}")?;
    }
    eprintln!("Verified source archives: {count}");
    Ok(())
}

fn verified(dl: &Path, records: &str) -> Result<Archives> {
    let mut files = BTreeMap::new();
    for line in records.lines() {
        let Some((name, hash)) = line.split_once(' ') else {
            continue;
        };
        if !hex(hash, 64)
            || name.is_empty()
            || name.starts_with('.')
            || name.ends_with(".dl")
            || name.ends_with(".hash")
            || name.ends_with(".tmp")
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._+-~".contains(&c))
        {
            continue;
        }
        if let Some(previous) = files.get(name) {
            ensure!(previous == hash, "conflicting source hashes: {name}");
            continue;
        }
        let src = dl.join(name);
        match src.symlink_metadata() {
            Ok(meta) if meta.is_file() && meta.len() > 0 => (),
            Ok(_) => continue,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err.into()),
        }
        ensure!(verify::digest(&src)? == hash, "bad source checksum: {name}");
        files.insert(name.to_owned(), hash.to_owned());
    }
    ensure!(!files.is_empty(), "download: no verified source archives");
    Ok(Archives(files))
}

fn snapshot(dl: &Path, records: &Archives, out: &Path) -> Result<usize> {
    fs::create_dir(out)?;
    for (name, expected) in &records.0 {
        let src = dl.join(name);
        ensure!(src.symlink_metadata()?.is_file(), "source replaced: {name}");
        let dest = out.join(name);
        fs::copy(src, &dest)?;
        ensure!(
            verify::digest(&dest)? == *expected,
            "bad source checksum: {name}"
        );
    }
    Ok(records.0.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn cache_contains_only_approved_regular_files() -> Result<()> {
        let work = tempfile::tempdir()?;
        let root = work.path();
        fs::create_dir(root.join("dl"))?;
        for name in ["good", "partial.dl", "extra", "nohash"] {
            fs::write(root.join("dl").join(name), "abc")?;
        }
        symlink("good", root.join("dl/link"))?;
        let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let list = format!(
            "good {sha}\ngood {sha}\nlink {sha}\nmissing {sha}\nnohash skip\n../escape {sha}\npartial.dl {sha}\n"
        );
        let out = root.join("snapshot");
        let dl = root.join("dl");
        assert!(verified(&dl, "nohash skip").is_err());
        assert!(verified(&dl, &format!("missing {sha}")).is_err());
        let approved = verified(&dl, &list)?;
        assert_eq!(snapshot(&dl, &approved, &out)?, 1);
        assert_eq!(fs::read(out.join("good"))?, b"abc");
        assert_eq!(fs::read_dir(out)?.count(), 1);
        fs::write(root.join("dl/good"), "changed")?;
        assert!(verified(&dl, &list).is_err());
        assert!(snapshot(&dl, &approved, &root.join("bad")).is_err());
        Ok(())
    }
}
