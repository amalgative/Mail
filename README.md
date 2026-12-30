# Amalgative Mail

[![CI](https://github.com/amalgative/Mail/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/amalgative/Mail/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/amalgative/Mail?label=Release&color=brightgreen)](https://github.com/amalgative/Mail/releases/latest)

**A fast email, calendar, and contacts app for Linux, macOS, and Windows.**

Amalgative Mail stores your mail, schedules, and contacts locally on your machine, works offline by default, and includes optional AI assistance and user-approved automations without locking you into any cloud provider.

## Downloads

| Platform / Format | Primary | Alternate / Arch | Notes |
| --- | --- | --- | --- |
| **Linux AppImage** | [Amalgative-Mail-0.2.69-x86_64.AppImage](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-x86_64.AppImage) | [Amalgative-Mail-0.2.69-aarch64.AppImage](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-aarch64.AppImage) | Portable single-file binary (recommended for most Linux users) |
| **Debian / Ubuntu (`.deb`)** | [Amalgative-Mail-0.2.69-amd64.deb](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-amd64.deb) | [Amalgative-Mail-0.2.69-arm64.deb](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-arm64.deb) | No FUSE required |
| **Fedora / RHEL / openSUSE (`.rpm`)** | [Amalgative-Mail-0.2.69-x86_64.rpm](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-x86_64.rpm) | [Amalgative-Mail-0.2.69-aarch64.rpm](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-aarch64.rpm) | No FUSE required |
| **Flatpak (`.flatpak`)** | [Amalgative-Mail-0.2.69-x86_64.flatpak](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-x86_64.flatpak) | [Amalgative-Mail-0.2.69-aarch64.flatpak](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-aarch64.flatpak) | Sandboxed single-file bundle |
| **Arch Linux (`.pkg.tar.zst`)** | [amalgative-mail-0.2.69-1-x86_64.pkg.tar.zst](https://github.com/amalgative/Mail/releases/download/v0.2.69/amalgative-mail-0.2.69-1-x86_64.pkg.tar.zst) | [amalgative-mail-0.2.69-1-aarch64.pkg.tar.zst](https://github.com/amalgative/Mail/releases/download/v0.2.69/amalgative-mail-0.2.69-1-aarch64.pkg.tar.zst) | No FUSE required (`packaging/PKGBUILD` also included) |
| **macOS (`.dmg`)** | [Amalgative-Mail-0.2.69-macos-aarch64.dmg](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-macos-aarch64.dmg) | [Amalgative-Mail-0.2.69-macos-x64.dmg](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-macos-x64.dmg) | Apple Silicon (M1–M4) & Intel (unsigned) |
| **Windows (x64)** | [Amalgative-Mail-0.2.69-windows-x64-setup.exe](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-windows-x64-setup.exe) | [Amalgative-Mail-0.2.69-windows-x64.msi](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-windows-x64.msi) | NSIS installer & MSI package |
| **Windows (ARM64)** | [Amalgative-Mail-0.2.69-windows-arm64-setup.exe](https://github.com/amalgative/Mail/releases/download/v0.2.69/Amalgative-Mail-0.2.69-windows-arm64-setup.exe) | — | Native ARM64 NSIS installer (Snapdragon X, NVIDIA N1/N1X, Surface) |
| All Releases & Checksums | [GitHub Releases](https://github.com/amalgative/Mail/releases/latest) | — | Includes `.zsync` delta files, `SHA256SUMS`, and `SHA256SUMS.asc` (GPG signature) |

## Screenshots

| Mail (Dark) | Mail (Light) |
| :---: | :---: |
| ![Amalgative Mail Dark Mode](docs/screenshots/mail-dark.png) | ![Amalgative Mail Light Mode](docs/screenshots/mail-light.png) |

| Calendar | Tasks |
| :---: | :---: |
| ![Amalgative Mail Calendar](docs/screenshots/calendar-dark.png) | ![Amalgative Mail Tasks](docs/screenshots/tasks-dark.png) |

| Contacts | Settings |
| :---: | :---: |
| ![Amalgative Mail Contacts](docs/screenshots/contacts-dark.png) | ![Amalgative Mail Settings](docs/screenshots/settings-dark.png) |

## Features

- **Email:**
  - Fast three-pane layout with full keyboard navigation.
  - IMAP and SMTP support, including **Gmail / Google Workspace** (instant 16-character App Password or Desktop OAuth 2.0 PKCE with optional `client_secret`) and **Exchange Online / Microsoft 365** (custom corporate domains, Entra ID Modern Auth + tenant ID, and post-EWS Microsoft Graph Calendar/Contacts sync).
  - Native **Amalgative Server & Cloud** integration: verified `X-Amalgative-*` deep-link banners, chunked large attachment offload (`/uploads`), one-click save to Plan Room / Draft Space / Signing Request, Team CalDAV/CardDAV sync, Remote MCP Bridge (`POST /mcp`), Project Hub `mail_thread` filing, zero-knowledge E2EE multi-device config sync (AES-256-GCM), and live `@mention` SSE feed.
  - Offline queueing with automatic retries when you reconnect.
  - Rich-text compose with file attachments, auto-saved drafts, signatures, and Undo Send.
  - Customizable mail rules and built-in junk filtering.
- **Calendar & Contacts:**
  - Day, week, month, and year calendar views with recurring-event and time zone support.
  - CalDAV and CardDAV sync, meeting invite RSVPs, and quick natural-language event creation.
  - Local address book with vCard import/export and smart recipient autocomplete.
- **Privacy & Security by Default:**
  - Offline storage with full-text search across your messages and attachments.
  - Encrypted TLS connections and OS keyring credential storage.
  - Sanitized HTML email rendering inside an isolated viewer.
  - Strict network controls, including a local-only mode that blocks all external connections.
- **Optional AI & Automations:**
  - Turned off by default—bring your own local model server or connect an API provider (such as Anthropic or OpenAI-compatible endpoints) with monthly spending limits.
  - Summarize threads, draft replies, extract action items, and run hybrid keyword + semantic search.
  - Built-in Model Context Protocol (MCP) support and bounded automations that require explicit approval for sensitive actions, support dry runs and undo, and record every action in an audit log.
- **Migration, Accessibility & Languages:**
  - Import existing mail and contacts from Apple Mail, Thunderbird profiles, and vCard files.
  - Screen-reader and keyboard accessibility support.
  - Available in English, Spanish, French, and Arabic (with full right-to-left layout support).

## Installing Amalgative Mail

Linux pre-built releases are tested automatically across Ubuntu (22.04, 24.04), Debian (12, 13), Fedora (41, 42), Arch Linux, openSUSE Tumbleweed, and Linux Mint 22 for both `x86_64` and `aarch64`.

```bash
# Linux AppImage (portable, no install needed)
chmod +x Amalgative-Mail-*.AppImage
./Amalgative-Mail-*.AppImage

# Debian / Ubuntu / Linux Mint (.deb, no FUSE required)
sudo apt install ./Amalgative-Mail-*.deb

# Fedora / RHEL / openSUSE (.rpm, no FUSE required)
sudo dnf install ./Amalgative-Mail-*.rpm

# Flatpak (single-file bundle)
flatpak install --user ./Amalgative-Mail-*.flatpak

# Arch Linux (.pkg.tar.zst, no FUSE required)
sudo pacman -U ./amalgative-mail-*.pkg.tar.zst
```

On **macOS**, open the downloaded `.dmg` and drag **Amalgative Mail** to Applications. Because releases are currently unsigned, right-click the app → **Open** on first launch (or run `xattr -cr "/Applications/Amalgative Mail.app"`).

On **Windows**, run `Amalgative-Mail-*-windows-x64-setup.exe` (or the `.msi` package) on x64 PCs, or `Amalgative-Mail-*-windows-arm64-setup.exe` on Windows on ARM PCs (Snapdragon X, NVIDIA N1/N1X, Surface).

### Verifying Releases (SHA-256 + GPG)

```bash
curl -fsSL https://amalgative.github.io/Mail/amalgative-mail.asc | gpg --import
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
```

### Auto-updating GPG-Signed APT & DNF Repositories (GitHub Pages)

```bash
# Debian / Ubuntu / Linux Mint
sudo mkdir -p /etc/apt/keyrings
curl -fsSL https://amalgative.github.io/Mail/amalgative-mail-archive-keyring.gpg | sudo tee /etc/apt/keyrings/amalgative-mail.gpg >/dev/null
echo "deb [signed-by=/etc/apt/keyrings/amalgative-mail.gpg] https://amalgative.github.io/Mail/apt ./" | sudo tee /etc/apt/sources.list.d/amalgative-mail.list
sudo apt update && sudo apt install amalgative-mail

# Fedora / RHEL / openSUSE
sudo tee /etc/yum.repos.d/amalgative-mail.repo <<'REPO'
[amalgative-mail]
name=Amalgative Mail
baseurl=https://amalgative.github.io/Mail/rpm
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=https://amalgative.github.io/Mail/amalgative-mail.asc
REPO
sudo dnf install amalgative-mail
```

To cleanly remove desktop integration entries created by the AppImage:

```bash
./Amalgative-Mail-*.AppImage --uninstall
```

## Building from Source & Development

No host Rust or Node.js installation is required—the build and test scripts run inside a pinned Docker container:

```bash
# Build the release AppImage into dist/
bash packaging/build.sh

# Run the full workspace test suite
bash packaging/cargo-in-container.sh test --workspace --locked

# Launch-test the AppImage across supported Linux distributions
bash packaging/test-matrix.sh
```

## Documentation & Security

- Architecture specifications and design records live in [`docs/`](docs/).
- Security architecture, threat model, and reporting instructions are in [`SECURITY.md`](SECURITY.md).
- Release legal review notes are in [`docs/legal-review-1.0.md`](docs/legal-review-1.0.md).

## Support Development

If Amalgative Mail is useful to you, voluntary contributions are welcome on [Ko-fi](https://ko-fi.com/amalgative).

## License

Amalgative Mail is licensed under the **Apache License, Version 2.0** (`Apache-2.0`). See [`LICENSE`](LICENSE) and [`docs/adr/0009-license-apache-2.md`](docs/adr/0009-license-apache-2.md).
