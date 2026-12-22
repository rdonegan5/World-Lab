#!/bin/sh
# Build the WASM solver and copy it next to the web page (docs/ is the GitHub Pages root).
set -e
cd "$(dirname "$0")/core"
cargo build --release --lib --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/worldsim_core.wasm ../docs/worldsim_core.wasm
echo "docs/worldsim_core.wasm updated"
