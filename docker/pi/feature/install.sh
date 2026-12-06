#!/bin/sh
set -eu

if [ -z "${VERSION:-}" ]; then
  echo "autopilot-pi: the version option is empty" >&2
  exit 1
fi

case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *)
    echo "autopilot-pi: pi has no build for $(uname -m)" >&2
    exit 1
    ;;
esac
# The release binary links glibc. ldd names the C library in use.
if ldd --version 2>&1 | grep -qi musl; then
  echo "autopilot-pi: pi has no build for musl images such as Alpine: use a Debian or Ubuntu image" >&2
  exit 1
fi

# From SHA256SUMS of the GitHub release.
case "$VERSION-$arch" in
  1.8.0-x64) sha256=acb943e33e71fe6f4db786f869724d3f43fa20dccac5d6b6b7e0d7461831a2f0 ;;
  1.8.0-arm64) sha256=028f26cc2d025091b994193660d5dc08ad50a71b4ec14928661ae3c9ab6e2f9e ;;
  *)
    echo "autopilot-pi: no pinned checksum for pi $VERSION ($arch)" >&2
    exit 1
    ;;
esac

if ! command -v curl >/dev/null; then
  if command -v apt-get >/dev/null; then
    apt-get update -q && apt-get install -y -q --no-install-recommends curl ca-certificates
  else
    echo "autopilot-pi: the image has no curl or apt-get" >&2
    exit 1
  fi
fi

tmp=$(mktemp -d)
curl -fsSL -o "$tmp/pi.tar.gz" "https://github.com/earendil-works/pi/releases/download/v$VERSION/pi-linux-$arch.tar.gz"
echo "$sha256  $tmp/pi.tar.gz" | sha256sum -c -
# The archive holds the folder pi/: the binary and the files that it loads next to it.
tar -xzf "$tmp/pi.tar.gz" -C /opt
ln -sf /opt/pi/pi /usr/local/bin/pi
rm -r "$tmp"
pi --version
