#!/bin/bash
# Workaround script to run Trauso without snap's glibc interference

# Clear snap environment
unset SNAP
unset SNAP_DATA
unset SNAP_COMMON
unset SNAP_NAME

# Use system glibc instead of snap's
export LD_LIBRARY_PATH=/usr/lib/x86_64-linux-gnu:/lib/x86_64-linux-gnu:$LD_LIBRARY_PATH

# Remove snap from library path if it exists
export LD_LIBRARY_PATH=$(echo "$LD_LIBRARY_PATH" | sed 's|/snap/[^:]*:||g')

# Build the frontend first
cd "$(dirname "$0")"
npm run build

# Start the development server with Tauri
echo "Starting Trauso... (using system libraries instead of snap)"
npm run tauri dev
