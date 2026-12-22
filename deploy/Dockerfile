# syntax=docker/dockerfile:1
# signalbox sidecar image: panel UI + admin agent + pinned upstream shoes.
# Build from the repo root:  docker build -f deploy/Dockerfile .
# Dependabot keeps the base images' digests current.

FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS base

# --- 1. frontend ---------------------------------------------------------
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# The mock hub imports the editor schema from the repo root (../../../schema
# from src/mock/), and vue-tsc type-checks it.
COPY schema/ /src/schema/
RUN npm run build

# --- 2. signalbox (native musl: alpine builds for its own arch) ---------
FROM rust:1.99.1-alpine@sha256:44819b27be4c97b0e4d7203bd2e02c4820f97700211b6a37fb4c246a2de59383 AS agent
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY sidecar/ sidecar/
# rust-embed reads ../frontend/dist relative to sidecar/.
COPY --from=frontend /src/frontend/dist frontend/dist
# include_str! embeds ../schema/shoes-config.*.json relative to sidecar/.
COPY schema/ schema/
WORKDIR /src/sidecar
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/sidecar/target \
    cargo build --release --locked \
 && cp target/release/signalbox /signalbox

# --- 3. pinned shoes --------------------------------------------------------
# The release asks distributors to keep LICENSE, THIRD_PARTY_NOTICES.md and
# licenses/ with the binary; they go to /usr/share/licenses/shoes/.
FROM base AS shoes
ARG TARGETARCH
ARG PINS_FILE=deploy/shoes-pins.env
COPY ${PINS_FILE} /pins.env
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) ARCH=x86_64 ;; \
      arm64) ARCH=aarch64 ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    . /pins.env; \
    eval "SHA=\${SHOES_SHA256_${ARCH}_unknown_linux_musl}"; \
    asset="shoes-${ARCH}-unknown-linux-musl.tar.gz"; \
    wget -q -O "/tmp/${asset}" \
      "https://github.com/${SHOES_REPO}/releases/download/${SHOES_VERSION}/${asset}"; \
    echo "${SHA}  /tmp/${asset}" | sha256sum -c -; \
    mkdir /tmp/shoes; tar -xzf "/tmp/${asset}" -C /tmp/shoes; \
    bin=$(find /tmp/shoes -type f -name shoes | head -n1); \
    install -m 0755 "${bin}" /shoes; \
    /shoes --version; \
    src=$(dirname "${bin}"); \
    install -d -m 0755 /licenses; \
    install -m 0644 "${src}/LICENSE" "${src}/THIRD_PARTY_NOTICES.md" /licenses/; \
    [ -d "${src}/licenses" ] || { echo "no licenses/ in ${asset}" >&2; exit 1; }; \
    cp -R "${src}/licenses" /licenses/licenses; \
    chmod -R u+rwX,go+rX,go-w /licenses

# --- 4. runtime -------------------------------------------------------------
FROM base
COPY --from=agent /signalbox /usr/local/bin/signalbox
COPY --from=shoes /shoes /usr/local/bin/shoes
COPY --from=shoes /licenses /usr/share/licenses/shoes
# shoes uses ports below 1024 as a non-root user: the hub may (=p, which lets
# it start without the capability too) and passes that on (limits.rs). On
# shoes' own file it would be lost under no-new-privileges.
RUN apk add --no-cache libcap \
 && setcap cap_net_bind_service=p /usr/local/bin/signalbox \
 && apk del libcap \
 && install -d -o 65532 -g 65532 -m 0700 /var/lib/signalbox \
 && install -d -o 65532 -g 65532 -m 0700 /etc/signalbox \
 && install -d -o 65532 -g 65532 -m 0755 /run/signalbox
USER 65532:65532
VOLUME ["/var/lib/signalbox", "/etc/signalbox"]
EXPOSE 8443
# The hub's health, not shoes': a bad listener doesn't make it unhealthy.
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --start-interval=2s \
  CMD ["signalbox", "healthcheck"]
# The hub has to be the first process, or the capability is lost on the way.
ENTRYPOINT ["signalbox"]
CMD ["serve", "--init"]
