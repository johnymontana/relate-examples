#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/wasm"
export RUSTUP_TOOLCHAIN=1.100.1
export RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=$PWD=/example"
rustup target add wasm32-unknown-unknown
wasm-pack build --target web --release --out-dir pkg --out-name vault --no-pack -- --locked
gzip -n -9 -c pkg/vault_bg.wasm > pkg/vault.wasm.gz
cp pkg/vault.wasm.gz pkg/vault.js ../../docs/playground/
