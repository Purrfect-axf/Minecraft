# Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Signed Artifacts & Build Provenance

- **Official Releases Only:** Windows release binaries and installers published on [GitHub Releases](https://github.com/Purrfect-axf/Minecraft/releases) — including the desktop installers (`Voxelyth-Setup.exe`, `Voxelyth_<version>_x64-setup.exe`, `Voxelyth_<version>_x64_en-US.msi`) and the standalone executable (`mc-dashboard-win-x64.exe`) — are built exclusively by automated CI/CD workflows (`.github/workflows/release.yml`) on GitHub-hosted runners directly from public tagged commits in `https://github.com/Purrfect-axf/Minecraft`.
- **No Local Release Signing:** Official release artifacts are never built or code-signed on personal developer workstations.
- **Additional Integrity Verification:** In addition to Windows Authenticode signatures, official releases publish `.sha256` checksums and Ed25519 update signatures (`latest.json` / `.sig`) verified by the Tauri updater before applying updates.
- **Publisher Identity:** Signed Windows releases display **SignPath Foundation** as the verified publisher.

## Team Roles & Security Controls

| Role | GitHub Account | Responsibilities |
| :--- | :--- | :--- |
| **Committer & Reviewer** | `@Purrfect-axf` | Writes, reviews, and maintains source code and CI workflows |
| **Approver** | `@Purrfect-axf` | Reviews release builds and approves signing requests |

- All accounts with repository write access or signing-approval authority enforce Multi-Factor Authentication (MFA / 2FA).

## Privacy Policy

- **No Telemetry or Tracking:** Voxelyth does not collect, store, or transmit analytics, crash telemetry, usage tracking, or personal data to the project author or third-party tracking services.
- **Local-First Storage:** Configuration (`.env`), SQLite databases, logs, backups, and Minecraft server files remain strictly on the user's machine (`%LOCALAPPDATA%\com.purrfect.voxelyth` or user-selected directories).
- **Outbound Network Requests:** Voxelyth makes network requests only for:
  1. Checking and downloading application updates from GitHub Releases (`Purrfect-axf/Minecraft`).
  2. User-initiated downloads of Minecraft server software (Mojang, PaperMC, Fabric, Forge, NeoForge), Java runtimes (Eclipse Adoptium), and mods/plugins/modpacks (Modrinth, CurseForge).
  3. Optional user-configured integrations (Discord Webhooks and multi-node communication over user-managed LAN / Radmin VPN).

## Reporting Issues

If you suspect a tampered binary, security vulnerability, or unexpected behavior in an official release, please report it via [GitHub Issues](https://github.com/Purrfect-axf/Minecraft/issues).
