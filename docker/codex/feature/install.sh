#!/bin/sh
set -eu

if [ -z "${VERSION:-}" ]; then
  echo "autopilot-codex: the version option is empty" >&2
  exit 1
fi

# The musl builds are static, so they run on glibc and musl images alike.
case "$(uname -m)" in
  x86_64 | amd64) target=x86_64-unknown-linux-musl ;;
  aarch64 | arm64) target=aarch64-unknown-linux-musl ;;
  *)
    echo "autopilot-codex: Codex has no build for $(uname -m)" >&2
    exit 1
    ;;
esac

# From the digests of the GitHub release assets.
case "$VERSION-$target" in
  0.174.0-x86_64-unknown-linux-musl) sha256=f724403204e9c42ce4d4f7d4a3de15b1d7aadb267cd0dd86e1f8d6e6da54aca1 ;;
  0.174.0-aarch64-unknown-linux-musl) sha256=0e9d1672dababe7ff0acdb78126d44faefaba7481805e7f1adad6f96e371275f ;;
  *)
    echo "autopilot-codex: no pinned checksum for Codex $VERSION ($target)" >&2
    exit 1
    ;;
esac

if ! command -v curl >/dev/null; then
  if command -v apt-get >/dev/null; then
    apt-get update -q && apt-get install -y -q --no-install-recommends curl ca-certificates
  elif command -v apk >/dev/null; then
    apk add --no-cache curl ca-certificates
  else
    echo "autopilot-codex: the image has no curl, apt-get or apk" >&2
    exit 1
  fi
fi

tmp=$(mktemp -d)
curl -fsSL -o "$tmp/codex.tar.gz" "https://github.com/openai/codex/releases/download/rust-v$VERSION/codex-$target.tar.gz"
echo "$sha256  $tmp/codex.tar.gz" | sha256sum -c -
tar -xzf "$tmp/codex.tar.gz" -C "$tmp"
install -m 0755 "$tmp/codex-$target" /usr/local/bin/codex
rm -r "$tmp"
codex --version
