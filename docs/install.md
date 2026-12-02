# Install Mailcubby

Every way to install and run Mailcubby: Homebrew, Windows (WinGet and Scoop), Docker, prebuilt binaries as a service, and building from source.

## Homebrew (macOS and Linux, local mode)

```sh
brew install mailcubby/tap/mailcubby
brew services start mailcubby
```

The service runs local mode: web UI on http://localhost:8025, SMTP on `localhost:1025`, data in `$(brew --prefix)/var/mailcubby`, log in `$(brew --prefix)/var/log/mailcubby.log`. It starts again at login. Stop Mailpit (`brew services stop mailpit`) or anything else on ports 1025 and 8025 first.

Like the plain binary, the service listens on all interfaces so Docker containers and VMs can reach it, and local mode has no authentication. To listen on loopback only (or change any other setting), create `~/.homebrew/services/mailcubby.env` (`$XDG_CONFIG_HOME/homebrew/services/mailcubby.env` if `XDG_CONFIG_HOME` is set) and restart. This needs Homebrew 6.0.15 or later; the file is kept across upgrades and must not be group or world writable:

```sh
dir="${XDG_CONFIG_HOME:+$XDG_CONFIG_HOME/homebrew}"; dir="${dir:-$HOME/.homebrew}/services"
mkdir -p "$dir"
(umask 077; cat > "$dir/mailcubby.env" <<'EOF'
MAILCUBBY_HTTP_ADDR=127.0.0.1:8025
MAILCUBBY_SMTP_ADDR=127.0.0.1:1025
EOF
)
brew services restart mailcubby
```

On older Homebrew the service ignores that file: run `MAILCUBBY_HTTP_ADDR=127.0.0.1:8025 MAILCUBBY_SMTP_ADDR=127.0.0.1:1025 mailcubby serve` yourself, or use the LaunchAgent or systemd unit below with those variables added.

Stop with `brew services stop mailcubby`; upgrade with `brew upgrade mailcubby && brew services restart mailcubby`. Homebrew only loads formulae from trusted taps: the fully qualified `brew install mailcubby/tap/mailcubby` trusts the formula for you; otherwise run `brew trust --tap mailcubby/tap` first. Mailcubby is not in homebrew-core (see [ADR 0008](https://github.com/mailcubby/mailcubby/blob/main/docs/decisions/0008-homebrew-formula.md)).

## Windows (WinGet, Scoop, or ZIP)

Mailcubby ships as a single static `mailcubby.exe` (`amd64` and `arm64`, pure-Go SQLite) with no external runtime dependencies (see [ADR 0013](https://github.com/mailcubby/mailcubby/blob/main/docs/decisions/0013-windows-scoop-and-winget.md)).

### WinGet (built into Windows 10 and 11)

```powershell
winget install -e --id Mailcubby.Mailcubby
```

Upgrade with `winget upgrade -e --id Mailcubby.Mailcubby`.

### Scoop (no administrator privileges required)

```powershell
scoop bucket add mailcubby https://github.com/mailcubby/scoop-bucket
scoop install mailcubby
```

Upgrade with `scoop update mailcubby`.

### Running on Windows

Start local mode from PowerShell or Command Prompt (web UI on http://localhost:8025, SMTP on `localhost:1025`, data in `.\data` unless `MAILCUBBY_DATA_DIR` is set):

```powershell
mailcubby serve
```

Like the macOS and Linux binaries, `mailcubby serve` listens on all interfaces in local mode (with no authentication). To bind to loopback only and store data under `%LOCALAPPDATA%\mailcubby`:

```powershell
$env:MAILCUBBY_HTTP_ADDR = "127.0.0.1:8025"
$env:MAILCUBBY_SMTP_ADDR = "127.0.0.1:1025"
$env:MAILCUBBY_DATA_DIR  = "$env:LOCALAPPDATA\mailcubby"
mailcubby serve
```

> **Note:** the Windows binary is not yet code-signed, so Windows SmartScreen may prompt for confirmation on first run. If you prefer not to use WinGet or Scoop, download `mailcubby_<version>_windows_amd64.zip` (or `arm64.zip`) from [GitHub Releases](https://github.com/mailcubby/mailcubby/releases) and extract `mailcubby.exe` onto your `PATH`.

To start Mailcubby automatically in the background at Windows sign-in (without third-party service wrappers), register a per-user scheduled task in PowerShell:

```powershell
$exe = (Get-Command mailcubby.exe).Source
$dataDir = "$env:LOCALAPPDATA\mailcubby"
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$action = New-ScheduledTaskAction -Execute $exe -Argument "serve" -WorkingDirectory $dataDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
Register-ScheduledTask -TaskName "Mailcubby" -Action $action -Trigger $trigger -Description "Mailcubby local email testing server"
Start-ScheduledTask -TaskName "Mailcubby"
```

Stop and remove the task with `Stop-ScheduledTask -TaskName "Mailcubby"; Unregister-ScheduledTask -TaskName "Mailcubby" -Confirm:$false`.

## Docker

Multi-arch images (`linux/amd64`, `linux/arm64`) are published to GHCR:

```sh
docker pull ghcr.io/mailcubby/mailcubby:latest
```

## Prebuilt binaries

Download the archive for your OS and architecture (`linux`, `darwin`, `windows` on `amd64` and `arm64`) from [GitHub Releases](https://github.com/mailcubby/mailcubby/releases), verify against `checksums.txt`, and place `mailcubby` on your `PATH`:

```sh
tar -xzf mailcubby_<version>_linux_amd64.tar.gz
./mailcubby version
```

## Run the Releases binary as a service

Without Homebrew, put the binary at `~/.local/bin/mailcubby` and run it in local mode at login with the service files that ship in the release archive under `deploy/` (data in `~/.local/share/mailcubby`). Run these commands in the directory where you extracted the archive.

macOS LaunchAgent (launchd needs absolute paths, so `sed` fills in your home directory):

```sh
mkdir -p ~/.local/bin && install -m 0755 mailcubby ~/.local/bin/mailcubby
xattr -d com.apple.quarantine ~/.local/bin/mailcubby 2>/dev/null || true  # downloaded with a browser
mkdir -p ~/Library/LaunchAgents
sed "s|__HOME__|$HOME|g" deploy/launchd/dev.mailcubby.plist > ~/Library/LaunchAgents/dev.mailcubby.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.mailcubby.plist
```

The binary is not signed or notarized, so Gatekeeper blocks it while it carries the quarantine attribute that browsers add (`curl` does not). Logs go to `~/Library/Logs/mailcubby.log`. After replacing the binary, restart with `launchctl kickstart -k gui/$(id -u)/dev.mailcubby`. Stop and remove with `launchctl bootout gui/$(id -u)/dev.mailcubby`, then delete `~/Library/LaunchAgents/dev.mailcubby.plist` so it does not start again at login.

Linux systemd user unit:

```sh
mkdir -p ~/.local/bin ~/.config/systemd/user && install -m 0755 mailcubby ~/.local/bin/mailcubby
cp deploy/systemd/mailcubby.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now mailcubby
```

Logs: `journalctl --user -u mailcubby`. To keep it running while you are logged out, run `loginctl enable-linger "$USER"`. Both files keep the default listen addresses; add `MAILCUBBY_HTTP_ADDR=127.0.0.1:8025` and `MAILCUBBY_SMTP_ADDR=127.0.0.1:1025` to the environment for loopback only.

### Server mode (Linux systemd system unit)

To run the standalone Linux binary in multi-tenant server mode without Docker, install it with the hardened system unit `deploy/systemd/mailcubby-server.service` from the release archive:

```sh
sudo install -m 0755 mailcubby /usr/local/bin/mailcubby
sudo useradd --system --user-group --no-create-home --home-dir /var/lib/mailcubby --shell /usr/sbin/nologin mailcubby
sudo install -d -m 0755 /etc/mailcubby
sudo install -m 0644 deploy/systemd/mailcubby-server.service /etc/systemd/system/mailcubby-server.service
```

Generate an application key (`mailcubby keygen`) and create `/etc/mailcubby/mailcubby.env` readable only by `root` (`chmod 0600`):

```sh
sudo sh -c 'umask 077 && cat > /etc/mailcubby/mailcubby.env <<EOF
MAILCUBBY_MODE=server
MAILCUBBY_BASE_URL=https://mail.example.com
MAILCUBBY_APP_KEY=$(/usr/local/bin/mailcubby keygen)
MAILCUBBY_DATA_DIR=/var/lib/mailcubby
MAILCUBBY_HTTP_ADDR=127.0.0.1:8025
MAILCUBBY_SMTP_HOSTNAME=mail.example.com
MAILCUBBY_SMTP_TLS_CERT=/etc/letsencrypt/live/mail.example.com/fullchain.pem
MAILCUBBY_SMTP_TLS_KEY=/etc/letsencrypt/live/mail.example.com/privkey.pem
MAILCUBBY_TRUSTED_PROXIES=127.0.0.1/32
EOF'
sudo chmod 0600 /etc/mailcubby/mailcubby.env
```

Enable and start the service (systemd creates `/var/lib/mailcubby` automatically via `StateDirectory=mailcubby` with mode `0700`):

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now mailcubby-server
```

Check logs and read the one-time setup token with `sudo journalctl -u mailcubby-server`. Put a reverse proxy (Caddy, nginx, or Traefik — see [Reverse proxy notes](server-mode.md#reverse-proxy-notes)) in front of `127.0.0.1:8025` for HTTPS. If you bind Mailcubby directly to privileged SMTP ports (`MAILCUBBY_SMTP_ADDR=:587` or `MAILCUBBY_SMTPS_ADDR=:465`), add `AmbientCapabilities=CAP_NET_BIND_SERVICE` and `CapabilityBoundingSet=CAP_NET_BIND_SERVICE` via `sudo systemctl edit mailcubby-server`, and ensure `mailcubby` can read the TLS certificate and key files (for example via `SupplementaryGroups=` or `ReadOnlyPaths=`; see comments in `mailcubby-server.service`).

## Build from source

Requires Go 1.27.4, Node.js 26 LTS, and pnpm 12.21.0:

```sh
make tools
make deps
make build-all
./bin/mailcubby version
```

`go install` is not supported: the web UI has to be built and embedded first, so use `make build-all`.
