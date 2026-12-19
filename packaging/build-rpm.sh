#!/usr/bin/env bash
# Build a FUSE-free Fedora/RHEL/openSUSE .rpm package from a built Amalgative Mail AppImage.
# Usage: bash packaging/build-rpm.sh <path-to-AppImage> <version> <x86_64|aarch64>
set -euo pipefail

APPIMAGE="${1:-}"
VERSION="${2:-}"
RPM_ARCH="${3:-x86_64}"

if [ -z "$APPIMAGE" ] || [ -z "$VERSION" ]; then
  echo "Usage: $0 <path-to-AppImage> <version> [x86_64|aarch64]" >&2
  exit 2
fi
[ -f "$APPIMAGE" ] || { echo "AppImage not found: $APPIMAGE" >&2; exit 2; }

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APPIMAGE_ABS="$(readlink -f "$APPIMAGE")"
OUT_DIR="${REPO_ROOT}/dist"
OUT_RPM="${OUT_DIR}/Amalgative-Mail-${VERSION}-${RPM_ARCH}.rpm"
mkdir -p "$OUT_DIR"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

chmod +x "$APPIMAGE_ABS"
(
  cd "$WORK"
  "$APPIMAGE_ABS" --appimage-extract >/dev/null
)

TOPDIR="${WORK}/rpmbuild"
mkdir -p "${TOPDIR}"/{BUILD,RPMS,SOURCES,SPECS,SRPMS,BUILDROOT}

SPEC="${TOPDIR}/SPECS/amalgative-mail.spec"
cat > "$SPEC" <<EOF
%global debug_package %{nil}
%global __strip /bin/true
%global __os_install_post %{nil}
%define _build_id_links none

Name:           amalgative-mail
Version:        ${VERSION}
Release:        1
Summary:        Fast email, calendar, and contacts client for Linux
License:        Apache-2.0
URL:            https://github.com/amalgative/Mail
BuildArch:      ${RPM_ARCH}
AutoReqProv:    no
Requires:       gtk3, dbus-libs, zlib

%description
Amalgative Mail stores your mail, schedules, and contacts locally, works
offline by default, and includes optional AI assistance and user-approved
automations. Packaged from the self-contained release payload — no FUSE required.

%install
rm -rf %{buildroot}
mkdir -p %{buildroot}/opt/amalgative-mail
mkdir -p %{buildroot}/usr/bin
mkdir -p %{buildroot}/usr/share/applications
mkdir -p %{buildroot}/usr/share/icons/hicolor/256x256/apps
mkdir -p %{buildroot}/usr/share/metainfo

cp -a "${WORK}/squashfs-root/." %{buildroot}/opt/amalgative-mail/
chmod 755 %{buildroot}/opt/amalgative-mail/AppRun %{buildroot}/opt/amalgative-mail/usr/bin/lm-mail
ln -s /opt/amalgative-mail/AppRun %{buildroot}/usr/bin/amalgative-mail
ln -s /opt/amalgative-mail/AppRun %{buildroot}/usr/bin/lm-mail

install -Dm644 "${REPO_ROOT}/packaging/amalgative-mail.desktop" %{buildroot}/usr/share/applications/amalgative-mail.desktop
sed -i 's|^Exec=lm-mail|Exec=/usr/bin/amalgative-mail|g' %{buildroot}/usr/share/applications/amalgative-mail.desktop

if [ -f "${REPO_ROOT}/packaging/icon.png" ]; then
  install -Dm644 "${REPO_ROOT}/packaging/icon.png" %{buildroot}/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png
elif [ -f "${WORK}/squashfs-root/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png" ]; then
  install -Dm644 "${WORK}/squashfs-root/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png" %{buildroot}/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png
fi

if [ -f "${REPO_ROOT}/packaging/com.amalgative.mail.metainfo.xml" ]; then
  install -Dm644 "${REPO_ROOT}/packaging/com.amalgative.mail.metainfo.xml" %{buildroot}/usr/share/metainfo/com.amalgative.mail.metainfo.xml
fi

%post
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi

%postun
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi

%files
/opt/amalgative-mail
/usr/bin/amalgative-mail
/usr/bin/lm-mail
/usr/share/applications/amalgative-mail.desktop
/usr/share/icons/hicolor/256x256/apps/amalgative-mail.png
/usr/share/metainfo/com.amalgative.mail.metainfo.xml
EOF

rpmbuild --define "_topdir ${TOPDIR}" --target "${RPM_ARCH}" -bb "$SPEC"
BUILT_RPM="$(find "${TOPDIR}/RPMS" -name '*.rpm' | head -n 1)"
[ -n "$BUILT_RPM" ] && [ -f "$BUILT_RPM" ] || { echo "rpmbuild did not emit an rpm" >&2; exit 1; }
cp "$BUILT_RPM" "$OUT_RPM"
echo "Built: ${OUT_RPM} ($(du -h "$OUT_RPM" | cut -f1))"
