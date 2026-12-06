FROM debian:13.4-slim

RUN apt-get update -q \
  && apt-get install -y -q --no-install-recommends git ca-certificates curl ripgrep \
  && apt-get clean && find /var/lib/apt/lists -type f -delete

COPY feature/install.sh /tmp/install-pi.sh
ARG PI_VERSION=1.8.0
RUN VERSION=$PI_VERSION sh /tmp/install-pi.sh && rm /tmp/install-pi.sh

WORKDIR /work
