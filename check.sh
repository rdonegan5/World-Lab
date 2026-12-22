#!/bin/sh
# Everything: Rust tests, WASM build, Node WASM tests, page self-test in headless Edge/Chrome.
set -e
cd "$(dirname "$0")"
(cd core && cargo test --release)
sh build.sh
node --test tests/wasm.test.mjs
node tools/page_test.mjs
