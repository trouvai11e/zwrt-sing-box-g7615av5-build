#!/usr/bin/env bash
set -euo pipefail
cargo fmt --check
cargo check --locked --all-targets
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
bash ci/spec.sh
node --test tests/upstream.cjs tests/runner.cjs tests/updates.cjs
sh tests/test-smoke-zxsec.sh
bash tests/defaults.sh
bash tests/draft.sh
bash tests/ci-build.sh
