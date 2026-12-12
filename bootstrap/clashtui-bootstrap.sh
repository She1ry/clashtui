#!/bin/sh
# Linux bootstrap for the latest stable clashtui release.
#
# By default it follows GitHub's latest stable release. Pass --tag to select a
# specific release. Nothing is fetched or written before the host checks pass;
# the tarball is accepted only when its SHA-256 matches the published sidecar.
# First-run setup asks before any privileged step.
#
# Usage:
#   sh clashtui-bootstrap.sh [--tag v1.0.4] [--prefix DIR]
#                            [--from FILE] [--base-url URL] [--repo OWNER/NAME]
#                            [--no-setup] [--dry-run] [--yes] [-h|--help]
#
# Offline testing: --from FILE skips the download and --base-url redirects it.

set -eu

# The release this bootstrap is built for. A release asset is published beside
# its own tag, so this value and the workflow tag must agree.
PINNED_TAG="v1.0.4"
DEFAULT_REPO="She1ry/clashtui"
MIN_NODE_MAJOR=22
# Read-only service-mode probes. They describe setup behavior but never gate package installation.
systemd_dir="${CLASHTUI_SYSTEMD_DIR:-/run/systemd/system}"
openrc_softlevel="${CLASHTUI_OPENRC_SOFTLEVEL:-/run/openrc/softlevel}"

tag=""
repo="$DEFAULT_REPO"
prefix="${HOME:-}/.local"
base_url=""
from_file=""
setup=1
dry_run=0
assume_yes=0

say() { printf '%s\n' "$*"; }
err() { printf 'clashtui-bootstrap: %s\n' "$*" >&2; }

can_open_tty() {
  [ -t 0 ] && return 0
  ( : < /dev/tty ) 2>/dev/null
}

usage() {
  cat <<'EOF'
Usage: sh clashtui-bootstrap.sh [options]

  --tag TAG        install this exact release (default: latest stable)
  --prefix DIR     user-writable install prefix (default: $HOME/.local)
  --from FILE      install a local tarball instead of downloading
  --base-url URL   download from URL instead of the GitHub release page
  --repo OWNER/NAME  repository the assets live in
  --no-setup       install only; do not start first-run setup
  --dry-run        print what would run, change and fetch nothing
  --yes            skip the confirmation prompt (still prints the plan)
  -h, --help       show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --tag) tag="${2:-}"; [ -n "$tag" ] || { err "--tag needs a value"; exit 2; }; shift 2 ;;
    --prefix) prefix="${2:-}"; [ -n "$prefix" ] || { err "--prefix needs a directory"; exit 2; }; shift 2 ;;
    --from) from_file="${2:-}"; [ -n "$from_file" ] || { err "--from needs a file"; exit 2; }; shift 2 ;;
    --base-url) base_url="${2:-}"; [ -n "$base_url" ] || { err "--base-url needs a value"; exit 2; }; shift 2 ;;
    --repo) repo="${2:-}"; [ -n "$repo" ] || { err "--repo needs OWNER/NAME"; exit 2; }; shift 2 ;;
    --no-setup) setup=0; shift ;;
    --dry-run) dry_run=1; shift ;;
    --yes) assume_yes=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) err "unknown option: $1"; usage >&2; exit 2 ;;
  esac
done

if [ -n "$tag" ]; then
  case "$tag" in
    v[0-9]*.*) : ;;
    *) err "refusing a tag that is not a version: $tag"; exit 2 ;;
  esac
  case "$tag" in
    *-*) release_channel="prerelease" ;;
    *) release_channel="stable" ;;
  esac
  release_label="$tag (${release_channel} release)"
  asset="clashtui-node-${tag}.tgz"
  [ -n "$base_url" ] || base_url="https://github.com/${repo}/releases/download/${tag}"
else
  release_label="latest stable release"
  release_channel="stable"
  asset="clashtui-node.tgz"
  [ -n "$base_url" ] || base_url="https://github.com/${repo}/releases/latest/download"
fi
checksum_asset="${asset}.sha256"

# ---------------------------------------------------------------- host checks
# Every requirement is reported at once, before any network or filesystem work.
missing=""
[ "$(uname -s 2>/dev/null || echo unknown)" = "Linux" ] || missing="${missing} linux"

kernel_arch="$(uname -m 2>/dev/null || echo unknown)"
case "$kernel_arch" in
  x86_64|amd64) arch="amd64" ;;
  aarch64|arm64) arch="arm64" ;;
  *) arch=""; missing="${missing} architecture" ;;
esac

if [ -d "$systemd_dir" ]; then
  service_manager="systemd"
elif [ -f "$openrc_softlevel" ]; then
  service_manager="openrc"
else
  service_manager="external"
fi

if command -v node >/dev/null 2>&1; then
  node_version="$(node -v 2>/dev/null || echo v0)"
  node_major="$(printf '%s' "$node_version" | sed -e 's/^v//' -e 's/\..*$//')"
  case "$node_major" in
    ''|*[!0-9]*) node_major=0 ;;
  esac
  [ "$node_major" -ge "$MIN_NODE_MAJOR" ] || missing="${missing} node"
else
  node_version="not found"
  missing="${missing} node"
fi

if command -v npm >/dev/null 2>&1; then
  # A failing npm is missing npm, even when it printed something first.
  if npm_out="$(npm --version 2>/dev/null)"; then npm_version="$npm_out"; else npm_version=""; fi
  [ -n "$npm_version" ] || missing="${missing} npm"
else
  npm_version=""
  missing="${missing} npm"
fi

case "$prefix" in
  /*) : ;;
  *) missing="${missing} prefix" ;;
esac

say "clashtui bootstrap"
say "  release    ${release_label}"
say "  asset      ${asset}"
say "  host       $(uname -s 2>/dev/null || echo unknown) ${kernel_arch}${arch:+ -> ${arch}}"
say "  node       ${node_version}${npm_version:+ / npm ${npm_version}}"
say "  services   ${service_manager}"
say "  prefix     ${prefix}"
if [ -n "$from_file" ]; then
  say "  source     local file ${from_file}"
else
  say "  source     ${base_url}"
fi

if [ -n "$missing" ]; then
  err "this host is not ready:$(printf ' %s' $missing)"
  err "requirements are Linux, amd64/arm64, Node.js >= ${MIN_NODE_MAJOR} and npm, with a writable prefix."
  err "nothing was downloaded, installed or changed."
  exit 2
fi

# --------------------------------------------------------------- download plan
fetch_to=""
if [ -n "$from_file" ]; then
  [ -f "$from_file" ] || { err "--from does not name a readable file: ${from_file}"; exit 2; }
  tarball="$from_file"
else
  downloader=""
  if command -v curl >/dev/null 2>&1; then
    downloader="curl"
  elif command -v wget >/dev/null 2>&1; then
    downloader="wget"
  else
    err "neither curl nor wget is available, so the release asset cannot be fetched."
    err "use --from FILE to install a tarball you already have; nothing was changed."
    exit 2
  fi
  fetch_to="$(mktemp -d "${TMPDIR:-/tmp}/clashtui-bootstrap-XXXXXX")"
  tarball="${fetch_to}/${asset}"
  cleanup() { [ -n "$fetch_to" ] && rm -rf "$fetch_to"; }
  trap cleanup EXIT INT TERM
fi

download() {
  url="$1"
  dest="$2"
  if [ "$downloader" = "curl" ]; then
    curl -fsSL "$url" -o "$dest"
  else
    wget -qO "$dest" "$url"
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  else
    printf ''
  fi
}

expected_sha=""
if [ "$dry_run" -eq 1 ]; then
  say ""
  say "Dry run: nothing will be fetched, written or installed."
  [ -n "$from_file" ] || say "  fetch ${base_url}/${asset}"
  [ -n "$from_file" ] || say "  fetch ${base_url}/${checksum_asset}"
  [ -n "$from_file" ] || say "  verify SHA-256 against ${checksum_asset}"
  say "  npm install --global --prefix ${prefix} --omit=dev ${tarball}"
  [ "$setup" -eq 1 ] && say "  ${prefix}/bin/clashtui   (first-run setup asks before any privileged step)"
  say "PATH guidance: ${prefix}/bin must be on PATH."
  exit 0
fi

if [ -z "$from_file" ]; then
  say ""
  say "fetching ${asset}"
  download "${base_url}/${asset}" "${tarball}" || {
    err "the release asset could not be fetched: ${base_url}/${asset}"
    err "nothing was installed; the existing installation is unchanged."
    exit 1
  }
  if command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1; then
    sidecar="${fetch_to}/${checksum_asset}"
    if download "${base_url}/${checksum_asset}" "${sidecar}" 2>/dev/null; then
      expected_sha="$(grep -o -E '[0-9a-f]{64}' "$sidecar" | head -n 1)"
    else
      err "the SHA-256 sidecar could not be fetched, so the download cannot be verified."
      err "nothing was installed; the existing installation is unchanged."
      exit 1
    fi
  else
    err "no sha256 tool is available to verify the download."
    err "nothing was installed; the existing installation is unchanged."
    exit 1
  fi
else
  if [ -f "${from_file}.sha256" ]; then
    expected_sha="$(grep -o -E '[0-9a-f]{64}' "${from_file}.sha256" 2>/dev/null | head -n 1)"
    if [ -z "$expected_sha" ]; then
      err "${from_file}.sha256 exists but is unreadable or holds no SHA-256, so the package cannot be verified."
      err "nothing was installed; the existing installation is unchanged."
      exit 1
    fi
  else
    err "no ${from_file}.sha256 beside the local tarball, so it cannot be verified."
    err "nothing was installed; the existing installation is unchanged."
    exit 1
  fi
fi

actual_sha="$(sha256_of "$tarball")"
if [ -z "$actual_sha" ] || [ "$actual_sha" != "$expected_sha" ]; then
  err "checksum verification FAILED for ${asset}"
  err "  expected ${expected_sha}"
  err "  actual   ${actual_sha}"
  err "the package was not installed; whatever is installed now is left as it is."
  exit 1
fi
say "verified ${actual_sha}"

# ---------------------------------------------------------------- install + run
if [ "$assume_yes" -eq 0 ] && can_open_tty; then
  printf 'Install ClashTui (%s) into %s? [y/N] ' "$release_label" "$prefix"
  if [ ! -t 0 ]; then
    read -r answer < /dev/tty
  else
    read -r answer
  fi
  case "$answer" in
    y|Y|yes|YES) : ;;
    *) say "Declined. Nothing was installed or changed."; exit 2 ;;
  esac
fi

say ""
say "installing into ${prefix}"
mkdir -p "$prefix" 2>/dev/null || {
  err "${prefix} is not creatable; choose another --prefix."
  exit 1
}
[ -w "$prefix" ] || {
  err "${prefix} is not writable by the current user; the bootstrap never elevates."
  exit 1
}

if ! npm install --global --prefix "$prefix" --omit=dev "$tarball"; then
  err "npm install failed; the previous installation is untouched."
  exit 1
fi

bin_dir="${prefix}/bin"
case ":${PATH:-}:" in
  *":${bin_dir}:"*) : ;;
  *)
    say ""
    say "${bin_dir} is not on PATH in this shell."
    say "For this shell, run:"
    say "  export PATH=\"${bin_dir}:\$PATH\""
    say "For future interactive Bash shells, add it to ~/.bashrc (or your shell's startup file):"
    say "  printf '%s\\n' 'export PATH=\"${bin_dir}:\$PATH\"' >> ~/.bashrc"
    say "You can also run the installed command by its full path:"
    say "  ${bin_dir}/clashtui"
    ;;
esac

say ""
if [ ! -x "${bin_dir}/clashtui" ]; then
  # npm reported success but left no entry point: say so instead of claiming a
  # working install, and do not guess at another location.
  err "${bin_dir}/clashtui is missing after install; the package did not link its entry point."
  exit 1
fi
if [ "$setup" -eq 1 ]; then
  if ! can_open_tty; then
    err "installed, but no interactive terminal is available. Run '${bin_dir}/clashtui' in a terminal to finish setup."
    exit 2
  fi
  say "installed. Starting first-run setup; review the plan before confirming system changes."
  if [ ! -t 0 ]; then
    "${bin_dir}/clashtui" < /dev/tty || exit $?
  else
    "${bin_dir}/clashtui" || exit $?
  fi
else
  say "installed. Run '${bin_dir}/clashtui' for first-run setup."
fi
