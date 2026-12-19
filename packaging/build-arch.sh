#!/usr/bin/env bash
# Build a FUSE-free Arch Linux .pkg.tar.zst package from a built Amalgative Mail AppImage.
# Usage: bash packaging/build-arch.sh <path-to-AppImage> <version> <x86_64|aarch64>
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
OUT_PKG="${OUT_DIR}/amalgative-mail-${VERSION}-1-${ARCH}.pkg.tar.zst"
mkdir -p "$OUT_DIR"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

chmod +x "$APPIMAGE_ABS"
(
  cd "$WORK"
  "$APPIMAGE_ABS" --appimage-extract >/dev/null
)

STAGE="${WORK}/pkg"
mkdir -p \
  "${STAGE}/opt/amalgative-mail" \
  "${STAGE}/usr/bin" \
  "${STAGE}/usr/share/applications" \
  "${STAGE}/usr/share/icons/hicolor/256x256/apps" \
  "${STAGE}/usr/share/metainfo"

cp -a "${WORK}/squashfs-root/." "${STAGE}/opt/amalgative-mail/"
chmod 755 "${STAGE}/opt/amalgative-mail/AppRun" "${STAGE}/opt/amalgative-mail/usr/bin/lm-mail"
ln -s /opt/amalgative-mail/AppRun "${STAGE}/usr/bin/amalgative-mail"
ln -s /opt/amalgative-mail/AppRun "${STAGE}/usr/bin/lm-mail"

install -Dm644 "${REPO_ROOT}/packaging/amalgative-mail.desktop" "${STAGE}/usr/share/applications/amalgative-mail.desktop"
sed -i 's|^Exec=lm-mail|Exec=/usr/bin/amalgative-mail|g' "${STAGE}/usr/share/applications/amalgative-mail.desktop"

if [ -f "${REPO_ROOT}/packaging/icon.png" ]; then
  install -Dm644 "${REPO_ROOT}/packaging/icon.png" "${STAGE}/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png"
elif [ -f "${WORK}/squashfs-root/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png" ]; then
  install -Dm644 "${WORK}/squashfs-root/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png" "${STAGE}/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png"
fi

if [ -f "${REPO_ROOT}/packaging/com.amalgative.mail.metainfo.xml" ]; then
  install -Dm644 "${REPO_ROOT}/packaging/com.amalgative.mail.metainfo.xml" "${STAGE}/usr/share/metainfo/com.amalgative.mail.metainfo.xml"
fi

SIZE_BYTES="$(du -sb "${STAGE}" | awk '{print $1}')"
BUILD_DATE="$(date +%s)"

cat > "${STAGE}/.PKGINFO" <<EOF
pkgname = amalgative-mail
pkgbase = amalgative-mail
pkgver = ${VERSION}-1
pkgdesc = Fast email, calendar, and contacts client for Linux
url = https://github.com/amalgative/Mail
builddate = ${BUILD_DATE}
packager = amalgative-luke <luke.r@amalgative.com>
size = ${SIZE_BYTES}
arch = ${ARCH}
license = Apache-2.0
provides = amalgative-mail
conflicts = amalgative-mail-appimage
depend = glibc
depend = gtk3
depend = dbus
depend = zlib
depend = hicolor-icon-theme
EOF

(
  cd "$STAGE"
  tar --numeric-owner --owner=0 --group=0 --zstd -cf "$OUT_PKG" .PKGINFO opt usr
)
echo "Built: ${OUT_PKG} ($(du -h "$OUT_PKG" | cut -f1))"
