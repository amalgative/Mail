#!/usr/bin/env bash
# Build a FUSE-free single-file Flatpak bundle from a built Amalgative Mail AppImage.
# Usage: bash packaging/build-flatpak.sh <path-to-AppImage> <version> <x86_64|aarch64>
set -euo pipefail

APPIMAGE="${1:-}"
VERSION="${2:-}"
ARCH="${3:-x86_64}"

if [ -z "$APPIMAGE" ] || [ -z "$VERSION" ]; then
  echo "Usage: $0 <path-to-AppImage> <version> [x86_64|aarch64]" >&2
  exit 2
fi
[ -f "$APPIMAGE" ] || { echo "AppImage not found: $APPIMAGE" >&2; exit 2; }

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APPIMAGE_ABS="$(readlink -f "$APPIMAGE")"
OUT_DIR="${REPO_ROOT}/dist"
OUT_FLATPAK="${OUT_DIR}/Amalgative-Mail-${VERSION}-${ARCH}.flatpak"
mkdir -p "$OUT_DIR"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

chmod +x "$APPIMAGE_ABS"
(
  cd "$WORK"
  "$APPIMAGE_ABS" --appimage-extract >/dev/null
)

cp "${REPO_ROOT}/packaging/com.amalgative.mail.yml" "${WORK}/com.amalgative.mail.yml"
cp "${REPO_ROOT}/packaging/com.amalgative.mail.metainfo.xml" "${WORK}/com.amalgative.mail.metainfo.xml"
sed -i 's|<launchable type="desktop-id">amalgative-mail.desktop</launchable>|<launchable type="desktop-id">com.amalgative.mail.desktop</launchable>|' "${WORK}/com.amalgative.mail.metainfo.xml"
cp "${REPO_ROOT}/packaging/amalgative-mail.desktop" "${WORK}/com.amalgative.mail.desktop"
sed -i 's|^Icon=.*|Icon=com.amalgative.mail|; s|^Exec=lm-mail|Exec=lm-mail|g' "${WORK}/com.amalgative.mail.desktop"
if [ -f "${REPO_ROOT}/packaging/icon.png" ]; then
  cp "${REPO_ROOT}/packaging/icon.png" "${WORK}/icon.png"
else
  cp "${WORK}/squashfs-root/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png" "${WORK}/icon.png"
fi

flatpak-builder \
  --user \
  --force-clean \
  --disable-rofiles-fuse \
  --arch="$ARCH" \
  --repo="${WORK}/repo" \
  "${WORK}/build" \
  "${WORK}/com.amalgative.mail.yml"

flatpak build-bundle \
  --arch="$ARCH" \
  "${WORK}/repo" \
  "$OUT_FLATPAK" \
  com.amalgative.mail

echo "Built: ${OUT_FLATPAK} ($(du -h "$OUT_FLATPAK" | cut -f1))"
