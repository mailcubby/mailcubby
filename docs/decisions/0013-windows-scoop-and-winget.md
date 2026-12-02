# ADR 0013: Distribute Windows local mode through Scoop and WinGet

- Status: Accepted
- Date: 2026-12-02

## Context

Mailcubby already ships static Windows archives (`mailcubby_<version>_windows_amd64.zip` and `mailcubby_<version>_windows_arm64.zip`, `CGO_ENABLED=0` with pure-Go SQLite) on GitHub Releases, and macOS/Linux users have a one-command install via Homebrew (ADR 0008). Windows developers expect a package manager install comparable to Mailpit (`winget install` / `scoop install`) instead of downloading and extracting ZIP files manually.

Constraints found while checking GoReleaser v2.20.3, Scoop, WinGet and PolyForm Shield (ADR 0007):

- **Scoop `main` bucket** requires open-source (OSI-approved) licenses or manual inclusion criteria. PolyForm Shield 1.0.0 is source-available, not OSI open source, so a self-hosted bucket (`mailcubby/scoop-bucket`, analogous to `mailcubby/homebrew-tap`) is the clean path with zero external gatekeepers.
- **WinGet (`microsoft/winget-pkgs`)** accepts commercial and source-available software as long as the manifest includes `License` and `LicenseUrl`. WinGet is built into Windows 10 and Windows 11, giving the widest reach with no extra client install.
- **GoReleaser v2.20.3** supports both `scoops` and `winget` natively against our existing Windows `.zip` archives (`amd64` and `arm64`), generating portable nested-installer manifests for WinGet (`NestedInstallerType: portable`) and a Scoop JSON manifest in `bucket/mailcubby.json`.
- **Chocolatey** adds a third community review queue and requires administrator privileges; Scoop (user-scope, no elevation) and WinGet (built-in) cover the vast majority of Windows developers without adding a third registry to maintain.
- **Code signing and Windows services**: Mailcubby's Windows binary is currently unsigned (like macOS builds in ADR 0008), so Windows SmartScreen may warn on first run. Neither Scoop nor WinGet provides a built-in service manager equivalent to `brew services`; users run `mailcubby serve` directly or register a per-user logon task with Windows Task Scheduler.

## Decision

Add `scoops` and `winget` publishers to `.goreleaser.yaml` and wire optional tokens in `.github/workflows/release.yml`:

1. **Scoop bucket (`mailcubby/scoop-bucket`)**:
   - Publishes `bucket/mailcubby.json` (Scoop's standard `bucket/` layout) for `windows_amd64` and `windows_arm64` archives.
   - Uses `license: "https://polyformproject.org/licenses/shield/1.0.0"` per Scoop's custom-license specification and ADR 0007.
   - Uses `SCOOP_BUCKET_GITHUB_TOKEN` (fine-grained PAT with `contents: write` on `mailcubby/scoop-bucket` only).
2. **WinGet (`Mailcubby.Mailcubby` in `microsoft/winget-pkgs`)**:
   - Generates version, installer (`zip` + nested `portable` for `x64` and `arm64`) and `en-US` locale manifests under `manifests/m/Mailcubby/Mailcubby/<version>`.
   - Pushes a branch (`mailcubby-<version>`) to our fork `mailcubby/winget-pkgs` and opens a cross-repository pull request to `microsoft/winget-pkgs` (`master`) using `WINGET_GITHUB_TOKEN` (a PAT with permission to push to `mailcubby/winget-pkgs` and open PRs against `microsoft/winget-pkgs`).
   - Declares `License: PolyForm Shield 1.0.0`, `LicenseUrl: https://polyformproject.org/licenses/shield/1.0.0`, `Author: NOOP`, `Copyright: Copyright (c) 2026 NOOP`.
3. **Graceful opt-in until repos and secrets exist**:
   - Both sections use `skip_upload: '{{ if isEnvSet "<TOKEN>" }}auto{{ else }}true{{ end }}'` and `envOrDefault` for the repository token.
   - Snapshot builds always generate and validate the manifests in `dist/`.
   - Stable releases skip Scoop and/or WinGet upload with a `::notice::` log in `release.yml` if the corresponding secret is unset, so releases never fail before the owner finishes one-time repository/secret setup. Once set, uploads run on every stable tag and skip pre-release tags (`auto`).

### One-time owner setup to enable publishing

- **Scoop**:
  1. Create public repository `mailcubby/scoop-bucket` (initialized with a `README.md` on `main`).
  2. Create a fine-grained GitHub token with `Contents: Read and write` scoped to `mailcubby/scoop-bucket` only, and save it as repository secret `SCOOP_BUCKET_GITHUB_TOKEN` in `mailcubby/mailcubby`.
- **WinGet**:
  1. Fork `microsoft/winget-pkgs` into `mailcubby/winget-pkgs`.
  2. Create a GitHub token with `public_repo` scope (classic PAT, required for cross-org PRs to `microsoft/winget-pkgs`) and save it as repository secret `WINGET_GITHUB_TOKEN` in `mailcubby/mailcubby`.
  3. On the first release PR to `microsoft/winget-pkgs`, complete Microsoft's automated validation and CLA/review checklist; subsequent version bumps follow the same automated PR flow.

## Consequences

- Zero new Go or npm dependencies and zero changes to the Windows binary or archive layout.
- Windows users get native `winget install -e --id Mailcubby.Mailcubby` and user-level `scoop bucket add mailcubby https://github.com/mailcubby/scoop-bucket && scoop install mailcubby`.
- Releases stay unblocked if one of the Windows secrets is rotated or not yet configured; once both are live and stable, `release.yml` can optionally be tightened to require them like `HOMEBREW_TAP_GITHUB_TOKEN`.
- Unsigned Windows binaries may trigger a SmartScreen warning; code signing remains a separate decision if adoption justifies a certificate.
