# Building Trauso on Ubuntu without Snap's glibc Interference

## Problem
Ubuntu 24.04 includes snap runtime which provides its own glibc. This causes conflicts when running Tauri applications built with Rust, resulting in:
```
symbol lookup error: /snap/core20/current/lib/x86_64-linux-gnu/libpthread.so.0: 
undefined symbol: __libc_pthread_init, version GLIBC_PRIVATE
```

## Solutions

### Solution 1: Use Docker (Recommended)
Build and run in a clean container without snap:

```bash
# Build in Docker
docker build -t trauso-app .

# Extract the binary
docker run --rm -v /home/shuvo/github/trauso:/app trauso-app \
  cp src-tauri/target/release/trauso /app/trauso-release

# Run the extracted binary
./trauso-release
```

### Solution 2: Use Podman (Alternative to Docker)
```bash
podman build -t trauso-app .
podman run --rm -v $(pwd):/app trauso-app \
  cp src-tauri/target/release/trauso /app/trauso-release
```

### Solution 3: Use System Glibc Override
```bash
#!/bin/bash
# Clear snap environment
unset SNAP SNAP_DATA SNAP_COMMON SNAP_NAME

# Use system libraries explicitly
export LD_LIBRARY_PATH=/usr/lib/x86_64-linux-gnu:/lib/x86_64-linux-gnu
export LD_PRELOAD=/lib/x86_64-linux-gnu/libc.so.6

# Rebuild
cd /home/shuvo/github/trauso
npm install
npm run build

# Run with system libraries
npm run tauri dev
```

### Solution 4: Remove Snap Runtime
If snap is not needed:
```bash
sudo snap remove snapd
sudo apt-get install --reinstall libc6
```

### Solution 5: Use Browser-only Version (Current Working State)
The frontend runs perfectly without the native wrapper:

```bash
cd /home/shuvo/github/trauso
npm run build
npm run preview
# Visit http://localhost:4173
```

## Current Status
✅ Frontend builds and runs successfully at http://localhost:4173
✅ React/TypeScript/Tailwind all working
⚠️ Tauri native app has glibc conflict (can be resolved with Docker)

## Docker Setup (Full Solution)

The [Dockerfile](./Dockerfile) provided:
- Uses clean Ubuntu 24.04 without snap
- Installs all Tauri dependencies from scratch
- Builds with system glibc, not snap's version
- Produces working binary

### Quick Start with Docker

```bash
# Build
docker build -t trauso-app .

# Run
docker run -it --rm \
  -e DISPLAY=$DISPLAY \
  -v /tmp/.X11-unix:/tmp/.X11-unix \
  -v /home/shuvo/github/trauso:/app \
  trauso-app \
  npm run tauri dev
```

## Environment Info
- OS: Ubuntu 24.04 LTS
- Node.js: 24.11.1
- npm: 11.6.2
- Rust: 1.93.0
- Tauri: 2.9.5
- Snap: Interfering with glibc

## Workaround Scripts Included
- `run-without-snap.sh` - Attempts environment variable workaround
- `build-clean.sh` - Separates frontend and backend builds

## Recommended Path Forward
1. Use the browser-based version (currently working perfectly)
2. Build release binary in Docker for native app deployment
3. Or fix snap interference using Solution 3 or 4 above
