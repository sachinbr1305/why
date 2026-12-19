#!/usr/bin/env bash
set -euo pipefail

# Install `why` and integrate it directly as `git why` on macOS and Linux.

INSTALL_DIR="${WHY_INSTALL_DIR:-$HOME/.local/share/why}"
BIN_DIR="${WHY_BIN_DIR:-$HOME/.local/bin}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 20+ is required. Install it from https://nodejs.org/" >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Error: Node.js 20+ is required (found v$NODE_MAJOR)." >&2
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "Error: Git is required." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR" "$BIN_DIR"
rm -rf "$INSTALL_DIR/src" "$INSTALL_DIR/bin"
cp -R "$REPO_ROOT/src" "$INSTALL_DIR/src"
cp -R "$REPO_ROOT/bin" "$INSTALL_DIR/bin"
cp "$REPO_ROOT/package.json" "$INSTALL_DIR/package.json"
chmod +x "$INSTALL_DIR/bin/why.js" "$INSTALL_DIR/bin/git-why.js"

ln -sf "$INSTALL_DIR/bin/why.js" "$BIN_DIR/why"
ln -sf "$INSTALL_DIR/bin/git-why.js" "$BIN_DIR/git-why"

git config --global alias.why "!node \"$INSTALL_DIR/bin/why.js\""

echo "Installed why and git-why to $BIN_DIR"
echo "Try:"
echo "  why --help"
echo "  git why --help"
echo "  git why init && git why hooks install"
echo ""
echo "Ensure $BIN_DIR is on your PATH."
echo "Desktop GUI releases: https://github.com/sachinbr1305/why/releases"
