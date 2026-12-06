#!/bin/sh
set -eu

if [ -z "${VERSION:-}" ]; then
  echo "autopilot-antigravity: the version option is empty" >&2
  exit 1
fi

case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *)
    echo "autopilot-antigravity: the Antigravity CLI has no build for $(uname -m)" >&2
    exit 1
    ;;
esac
# Alpine and other musl images need the musl build. ldd names the C library in use.
if ldd --version 2>&1 | grep -qi musl; then arch="${arch}_musl"; fi

# From the digests of the GitHub release assets.
case "$VERSION-$arch" in
  1.5.25-x64) sha256=1b46028b579c9e14ddff352caa5d921a4e9c6bd81cdfa936ab4c48ec5c217210 ;;
  1.5.25-arm64) sha256=b0b2245872d8d1663d62567ecb8c58138c92597aca8ebaabcdfa30b03bfb9115 ;;
  1.5.25-x64_musl) sha256=e8f5894f3bc78d8139da53113110761cd3426aa85362f4e68d8c1b9991df9a9f ;;
  1.5.25-arm64_musl) sha256=85683f699b605ee5a1866b9e762e1f58bbe692e2cf46db9fcb5a0d7ae3397917 ;;
  *)
    echo "autopilot-antigravity: no pinned checksum for the Antigravity CLI $VERSION ($arch)" >&2
    exit 1
    ;;
esac

if ! command -v curl >/dev/null; then
  if command -v apt-get >/dev/null; then
    apt-get update -q && apt-get install -y -q --no-install-recommends curl ca-certificates
  elif command -v apk >/dev/null; then
    apk add --no-cache curl ca-certificates
  else
    echo "autopilot-antigravity: the image has no curl, apt-get or apk" >&2
    exit 1
  fi
fi

tmp=$(mktemp -d)
curl -fsSL -o "$tmp/agy.tar.gz" "https://github.com/google-antigravity/antigravity-cli/releases/download/$VERSION/agy_cli_linux_$arch.tar.gz"
echo "$sha256  $tmp/agy.tar.gz" | sha256sum -c -
tar -xzf "$tmp/agy.tar.gz" -C "$tmp"
install -m 0755 "$tmp/antigravity" /usr/local/bin/agy
rm -r "$tmp"
agy --version
