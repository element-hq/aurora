#!/bin/bash
# Build the aurora WASM bindings against the SDK checkout at
# rust_modules/matrix-rust-sdk, per ubrn.config.yaml (rust.directory). The
# README says how to get it.
#
# Unlike build-wasm-bindings.sh this does NOT clone/reset/unshallow/patch - the
# local branch already pins uniffi 0.31 and carries photon. It DOES
# have to scaffold the `bindings/wasm` crate (which the upstream ref ships but
# the photon branch does not) via `ubrn generate web wasm-crate`.
set -euo pipefail

# Some transitive C deps (compiled via cc-rs) need clang to target wasm32.
# This box has clang-19 but not a bare `clang`, so point cc-rs at it.
if ! command -v clang >/dev/null 2>&1 && command -v clang-19 >/dev/null 2>&1; then
    export CC_wasm32_unknown_unknown=clang-19
    export CFLAGS_wasm32_unknown_unknown="--target=wasm32-unknown-unknown"
fi

SDK="rust_modules/matrix-rust-sdk"
# $SDK is matrix-rust-sdk-tachyon on branch matthew/tachyon-wasm (ubrn can't
# resolve paths outside the project). Its ruma is ../ruma-0.18-uniffi-0.31.
[ -d "$SDK" ] || { echo "Missing $SDK: see README"; exit 1; }
SDK_CARGO="$SDK/Cargo.toml"
NS="matrix_sdk matrix_sdk_base matrix_sdk_common matrix_sdk_crypto matrix_sdk_ffi matrix_sdk_ui"

remove_member() { sed -i.bak '/^[[:space:]]*"bindings\/wasm",$/d' "$SDK_CARGO" && rm -f "$SDK_CARGO.bak"; }
add_member() {
    grep -q '"bindings/wasm",' "$SDK_CARGO" || \
        { sed -i.bak 's#\(^[[:space:]]*"bindings/matrix-sdk-ffi",\)#\1\n    "bindings/wasm",#' "$SDK_CARGO" && rm -f "$SDK_CARGO.bak"; }
}

echo "==> Step 1: Clean generated bindings + any prior wasm crate..."
pnpm ubrn:clean || true
rm -rf "$SDK/bindings/wasm"
remove_member

echo "==> Step 2: Scaffold the bindings/wasm crate (Cargo.toml + lib.rs + index.web.ts)..."
pnpm exec ubrn generate web wasm-crate --config ubrn.config.yaml $NS

echo "==> Step 3: Add bindings/wasm to the SDK workspace members..."
add_member

echo "==> Step 4: First build pass (generates binding modules; may fail before they exist)..."
pnpm ubrn:web:build || echo "    (first pass failed as expected - binding modules now generated)"

echo "==> Step 5: Second build pass (compiles with complete sources)..."
pnpm ubrn:web:build

echo "==> Step 6: Fix index.web.ts wasm import (append ?url)..."
[ -f src/index.web.ts ] && { sed -i.bak -E "s/index_bg\\.wasm/index_bg.wasm?url/" src/index.web.ts && rm -f src/index.web.ts.bak; }

echo "==> Step 7: Optimise wasm (optional; skipped if wasm-opt missing)..."
WASM_FILE="src/generated/wasm-bindgen/index_bg.wasm"
if command -v wasm-opt >/dev/null 2>&1 && [ -f "$WASM_FILE" ]; then
    # WASM_NAMES=1 keeps function names, for readable CPU profiles.
    wasm-opt -Oz ${WASM_NAMES:+-g} "$WASM_FILE" -o "${WASM_FILE}.tmp" && mv "${WASM_FILE}.tmp" "$WASM_FILE"
else
    echo "    (skipping wasm-opt)"
fi

echo "==> ✓ Done."
