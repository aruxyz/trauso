#!/bin/bash
# Direct build script - builds Rust backend and Node frontend separately
# This avoids Tauri's native app wrapper which has the snap glibc issue

set -e

cd "$(dirname "$0")"

echo "=== Building Frontend ==="
npm install
npm run build

echo ""
echo "=== Building Rust Backend (as release binary) ==="
cd src-tauri
cargo build --release --lib

echo ""
echo "=== Build Complete ==="
echo "Frontend: dist/"
echo "Backend Library: target/release/libtrauso_lib.so (or .a/.dylib)"
echo ""
echo "To run the frontend only:"
echo "  npm run preview"
echo ""
echo "To use the Tauri app (if snap issue is fixed):"
echo "  cd .. && npm run tauri dev"
