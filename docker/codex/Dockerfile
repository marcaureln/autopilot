FROM debian:13.4-slim

RUN apt-get update -q \
  && apt-get install -y -q --no-install-recommends git ca-certificates curl ripgrep \
  && apt-get clean && find /var/lib/apt/lists -type f -delete

COPY feature/install.sh /tmp/install-codex.sh
ARG CODEX_VERSION=0.174.0
RUN VERSION=$CODEX_VERSION sh /tmp/install-codex.sh && rm /tmp/install-codex.sh

WORKDIR /work
