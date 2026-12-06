FROM debian:13.4-slim

RUN apt-get update -q \
  && apt-get install -y -q --no-install-recommends git ca-certificates curl ripgrep \
  && apt-get clean && find /var/lib/apt/lists -type f -delete

COPY feature/install.sh /tmp/install-agy.sh
ARG AGY_VERSION=1.5.25
RUN VERSION=$AGY_VERSION sh /tmp/install-agy.sh && rm /tmp/install-agy.sh

COPY settings.json /root/.gemini/antigravity-cli/settings.json

WORKDIR /work
