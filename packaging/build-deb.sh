#!/usr/bin/env bash
# Build a FUSE-free Debian/Ubuntu .deb package from a built Amalgative Mail AppImage.
# Usage: bash packaging/build-deb.sh <path-to-AppImage> <version> <amd64|arm64>
set -euo pipefail

APPIMAGE="${1:-}"
VERSION="${2:-}"
DEB_ARCH="${3:-amd64}"

if [ -z "$APPIMAGE" ] || [ -z "$VERSION" ]; then
  echo "Usage: $0 <path-to-AppImage> <version> [amd64|arm64]" >&2
  exit 2
fi
[ -f "$APPIMAGE" ] || { echo "AppImage not found: $APPIMAGE" >&2; exit 2; }

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APPIMAGE_ABS="$(readlink -f "$APPIMAGE")"
OUT_DIR="${REPO_ROOT}/dist"
OUT_DEB="${OUT_DIR}/Amalgative-Mail-${VERSION}-${DEB_ARCH}.deb"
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
  "${STAGE}/DEBIAN" \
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

INSTALLED_KB="$(du -sk "${STAGE}/opt" "${STAGE}/usr" | awk '{s+=$1} END {print s}')"

cat > "${STAGE}/DEBIAN/control" <<EOF
Package: amalgative-mail
Version: ${VERSION}
Section: mail
Priority: optional
Architecture: ${DEB_ARCH}
Installed-Size: ${INSTALLED_KB}
Depends: libc6 (>= 2.35), libgtk-3-0 | libgtk-3-0t64, libdbus-1-3, zlib1g
Maintainer: amalgative-luke <luke.r@amalgative.com>
Homepage: https://github.com/amalgative/Mail
Description: Fast email, calendar, and contacts client for Linux
 Amalgative Mail stores your mail, schedules, and contacts locally, works
 offline by default, and includes optional AI assistance and user-approved
 automations. Packaged from the self-contained release payload — no FUSE required.
EOF

cat > "${STAGE}/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
exit 0
EOF

cat > "${STAGE}/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
exit 0
EOF

chmod 755 "${STAGE}/DEBIAN/postinst" "${STAGE}/DEBIAN/postrm"

dpkg-deb --root-owner-group --build "$STAGE" "$OUT_DEB"
echo "Built: ${OUT_DEB} ($(du -h "$OUT_DEB" | cut -f1))"
