#!/usr/bin/env bash
# Build a GPG-signed APT + RPM repository site from GitHub Release .deb/.rpm assets
# suitable for publishing to GitHub Pages (gh-pages).
# Usage: bash packaging/build-repo-site.sh <assets-dir> <out-site-dir> <version> <owner/repo>
set -euo pipefail

ASSETS_DIR="${1:-}"
OUT_DIR="${2:-}"
VERSION="${3:-}"
REPO_SLUG="${4:-amalgative/Mail}"

if [ -z "$ASSETS_DIR" ] || [ -z "$OUT_DIR" ] || [ -z "$VERSION" ]; then
  echo "Usage: $0 <assets-dir> <out-site-dir> <version> [owner/repo]" >&2
  exit 2
fi

OWNER="${REPO_SLUG%%/*}"
REPO="${REPO_SLUG#*/}"
PAGES_BASE="https://${OWNER}.github.io/${REPO}"

rm -rf "$OUT_DIR"
mkdir -p "${OUT_DIR}/apt" "${OUT_DIR}/rpm"

KEY_FPR=""
if command -v gpg >/dev/null 2>&1; then
  KEY_FPR="$(gpg --list-secret-keys --with-colons 2>/dev/null | awk -F: '/^fpr:/{print $10; exit}' || true)"
fi
SIGNED=0
if [ -n "$KEY_FPR" ]; then
  SIGNED=1
  gpg --batch --yes --export "$KEY_FPR" > "${OUT_DIR}/amalgative-mail-archive-keyring.gpg"
  gpg --batch --yes --armor --export "$KEY_FPR" > "${OUT_DIR}/amalgative-mail.asc"
  echo "Signing APT & RPM repositories with GPG key ${KEY_FPR}"
fi

# --- APT repository ---
cp "${ASSETS_DIR}"/Amalgative-Mail-*.deb "${OUT_DIR}/apt/"
(
  cd "${OUT_DIR}/apt"
  dpkg-scanpackages --multiversion . /dev/null > Packages
  gzip -k -f Packages
  DATE_RFC="$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S UTC')"
  PKGS_SZ="$(stat -c%s Packages)"
  PKGS_GZ_SZ="$(stat -c%s Packages.gz)"
  PKGS_SHA="$(sha256sum Packages | awk '{print $1}')"
  PKGS_GZ_SHA="$(sha256sum Packages.gz | awk '{print $1}')"
  cat > Release <<EOF
Origin: Amalgative Mail
Label: Amalgative Mail
Suite: stable
Codename: stable
Architectures: amd64 arm64
Components: main
Date: ${DATE_RFC}
Description: Amalgative Mail APT package repository (v${VERSION})
SHA256:
 ${PKGS_SHA} ${PKGS_SZ} Packages
 ${PKGS_GZ_SHA} ${PKGS_GZ_SZ} Packages.gz
EOF
  if [ "$SIGNED" -eq 1 ]; then
    gpg --batch --yes --digest-algo SHA256 -u "$KEY_FPR" -abs -o Release.gpg Release
    gpg --batch --yes --digest-algo SHA256 -u "$KEY_FPR" --clearsign -o InRelease Release
  fi
)

# --- RPM repository ---
cp "${ASSETS_DIR}"/Amalgative-Mail-*.rpm "${OUT_DIR}/rpm/"
(
  cd "${OUT_DIR}/rpm"
  if [ "$SIGNED" -eq 1 ] && command -v rpmsign >/dev/null 2>&1; then
    GPG_BIN="$(command -v gpg)"
    rpmsign \
      --define "_gpg_name ${KEY_FPR}" \
      --define "_openpgp_sign_id ${KEY_FPR}" \
      --define "__gpg ${GPG_BIN}" \
      --define "_gpg_sign_cmd_extra_args --batch" \
      --addsign Amalgative-Mail-*.rpm
  fi
  createrepo_c --quiet .
  if [ "$SIGNED" -eq 1 ]; then
    gpg --batch --yes --digest-algo SHA256 -u "$KEY_FPR" --detach-sign --armor -o repodata/repomd.xml.asc repodata/repomd.xml
  fi
)

# --- Landing page ---
if [ "$SIGNED" -eq 1 ]; then
  APT_SNIPPET="sudo mkdir -p /etc/apt/keyrings
curl -fsSL ${PAGES_BASE}/amalgative-mail-archive-keyring.gpg | sudo tee /etc/apt/keyrings/amalgative-mail.gpg >/dev/null
echo \"deb [signed-by=/etc/apt/keyrings/amalgative-mail.gpg] ${PAGES_BASE}/apt ./\" | sudo tee /etc/apt/sources.list.d/amalgative-mail.list
sudo apt update && sudo apt install amalgative-mail"
  RPM_SNIPPET="sudo tee /etc/yum.repos.d/amalgative-mail.repo &lt;&lt;'REPO'
[amalgative-mail]
name=Amalgative Mail
baseurl=${PAGES_BASE}/rpm
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=${PAGES_BASE}/amalgative-mail.asc
REPO
sudo dnf install amalgative-mail"
  SIGN_NOTE=" · GPG-signed (<code>${KEY_FPR}</code>)"
else
  APT_SNIPPET="echo \"deb [trusted=yes] ${PAGES_BASE}/apt ./\" | sudo tee /etc/apt/sources.list.d/amalgative-mail.list
sudo apt update && sudo apt install amalgative-mail"
  RPM_SNIPPET="sudo tee /etc/yum.repos.d/amalgative-mail.repo &lt;&lt;'REPO'
[amalgative-mail]
name=Amalgative Mail
baseurl=${PAGES_BASE}/rpm
enabled=1
gpgcheck=0
REPO
sudo dnf install amalgative-mail"
  SIGN_NOTE=""
fi

cat > "${OUT_DIR}/index.html" <<EOF
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Amalgative Mail Package Repository</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 20px; line-height: 1.5; color: #1d1d1f; }
    pre { background: #f2f2f5; padding: 12px 14px; border-radius: 8px; overflow-x: auto; font-size: 13px; }
    h1 { margin-bottom: 4px; }
    .meta { color: #555; margin-top: 0; }
  </style>
</head>
<body>
  <h1>Amalgative Mail Linux Packages</h1>
  <p class="meta">Latest version: <strong>v${VERSION}</strong>${SIGN_NOTE} · <a href="https://github.com/${REPO_SLUG}/releases/latest">GitHub Releases</a></p>

  <h2>Debian / Ubuntu / Linux Mint (APT)</h2>
  <pre>${APT_SNIPPET}</pre>

  <h2>Fedora / RHEL / openSUSE (DNF / RPM)</h2>
  <pre>${RPM_SNIPPET}</pre>
</body>
</html>
EOF

echo "Built package repo site in ${OUT_DIR} (v${VERSION}, signed=${SIGNED})"
