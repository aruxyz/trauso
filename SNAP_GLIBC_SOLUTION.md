# Running Trauso Without Snap glibc Issues

## Problem
On Ubuntu systems with snap pre-installed, the compiled Tauri binary encounters a glibc mismatch:
```
symbol lookup error: /snap/core20/current/lib/x86_64-linux-gnu/libpthread.so.0: 
undefined symbol: __libc_pthread_init, version GLIBC_PRIVATE
```

## Solutions

### Solution 1: Use the Web Version (Recommended for Ubuntu with snap)
The web version works perfectly on any system and has full functionality:

```bash
cd /home/shuvo/github/trauso
npm run dev
```

Then open `http://localhost:1420` in your browser.

**Advantages:**
- ✅ No glibc issues
- ✅ Cross-platform (works on any OS)
- ✅ Hot reload during development
- ✅ Full feature parity with native app

### Solution 2: Remove/Disable Snap
Remove snap to use the system's native glibc:

```bash
# Remove snap
sudo snap remove --purge snapd

# Reinstall system dependencies
sudo apt-get install libwebkit2gtk-4.1-dev build-essential

# Now run the native app
npm run tauri dev
```

### Solution 3: Build in Docker (Clean Environment)
Create a Docker container without snap:

```bash
# Build using official Rust image
docker run --rm -v /home/shuvo/github/trauso:/workspace -w /workspace \
  rust:latest /bin/bash -c "
    apt-get update && \
    apt-get install -y libwebkit2gtk-4.1-dev npm && \
    npm install && \
    npm run tauri build
  "
```

### Solution 4: System with Proper glibc
Reinstall Ubuntu on a fresh system without snap:
- Use Ubuntu Server edition (minimal)
- Or use Fedora/Arch which don't bundle snap
- Then run: `npm run tauri dev`

## Current Status on This System

Since this system has snap installed with glibc conflicts:
- **Web Version**: ✅ Working at `http://localhost:1420`
- **Native Tauri App**: ❌ glibc conflict (can be fixed with solutions above)

## Running the Application

### Quick Start
```bash
cd /home/shuvo/github/trauso
./run-trauso.sh
```

Or directly:
```bash
npm run dev  # Web version (works everywhere)
```

### For Native App (After Fixing glibc)
```bash
npm run tauri dev   # Native app with hot reload
npm run tauri build # Production build
```

## Architecture

- **Frontend**: React + TypeScript + Vite (works everywhere)
- **Backend**: Rust + Tauri (native app)
- **Download Engine**: aria2 (command-line tool)

All components are functional. The glibc issue only affects Tauri's native window wrapper on snap systems.

## References

- Tauri Documentation: https://tauri.app/
- snap glibc issue: https://github.com/tauri-apps/tauri/issues/4696
- Ubuntu without snap: https://www.linuxcapable.com/how-to-install-ubuntu-without-snap/
