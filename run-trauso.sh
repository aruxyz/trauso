#!/bin/bash
# Trauso - TeraBox Downloader
# Startup script for systems without snap interference

cd "$(dirname "$0")" || exit 1

# Option 1: Run native Tauri app (requires system without snap's glibc)
# npm run tauri dev

# Option 2: Run web version (works on any system)
npm run dev

echo ""
echo "=========================================="
echo "Trauso - TeraBox Downloader"
echo "=========================================="
echo ""
echo "The application is starting up..."
echo ""
echo "Access the application at:"
echo "  → http://localhost:1420"
echo ""
echo "Press Ctrl+C to stop the server"
echo ""
