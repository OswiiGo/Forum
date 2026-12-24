#!/bin/sh
set -eu
cd "$(dirname "$0")"
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64) arch=amd64 ;;
  Linux/arm64|Linux/aarch64) arch=arm64 ;;
  *) echo "Use a Linux x86-64 or ARM64 host, or Docker Compose." >&2; exit 1 ;;
esac
exec "./bin/oswiigo-linux-$arch" "$@"
