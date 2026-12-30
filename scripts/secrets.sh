#!/bin/sh
# Searches every commit of every branch for passwords, keys and tokens with gitleaks (MIT).
# Works on macOS and Linux. Usage: sh scripts/secrets.sh
set -eu

version=8.30.1
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)               system=darwin_arm64 sum=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
  Darwin-x86_64)              system=darwin_x64   sum=dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709 ;;
  Linux-aarch64|Linux-arm64)  system=linux_arm64  sum=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;;
  Linux-x86_64)               system=linux_x64    sum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
  *) echo "No pinned gitleaks for $(uname -sm)" >&2; exit 2 ;;
esac

cd "$(dirname "$0")/.."
if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
  echo "This clone lacks older commits. Run: git fetch --unshallow" >&2
  exit 2
fi

file="gitleaks_${version}_${system}.tar.gz"
kept=.local/downloads
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM
if [ ! -f "$kept/$file" ]; then
  curl --disable --fail --silent --show-error --location --max-time 120 --proto =https --proto-redir =https \
    --output "$work/$file" "https://github.com/gitleaks/gitleaks/releases/download/v$version/$file"
  mkdir -p "$kept"
  mv "$work/$file" "$kept/$file"
fi

# The digest is checked every time, just before the program runs.
if command -v sha256sum >/dev/null; then actual=$(sha256sum "$kept/$file"); else actual=$(shasum -a 256 "$kept/$file"); fi
if [ "${actual%% *}" != "$sum" ]; then
  echo "$kept/$file doesn't have the pinned SHA-256. Delete it and try again" >&2
  exit 2
fi
tar -xzf "$kept/$file" -C "$work" gitleaks

# --redact keeps a secret that was found out of the terminal and the CI log.
"$work/gitleaks" git --no-banner --redact --exit-code 1 .
