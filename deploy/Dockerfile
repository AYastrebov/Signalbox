# syntax=docker/dockerfile:1
# shoes-admin sidecar image: panel UI + admin agent + pinned upstream shoes.
# Build from the repo root:  docker build -f deploy/Dockerfile .
# Dependabot keeps the base images' digests current.

FROM alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc AS base

# --- 1. frontend ---------------------------------------------------------
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# The mock hub imports the editor schema from the repo root (../../../schema
# from src/mock/), and vue-tsc type-checks it.
COPY schema/ /src/schema/
RUN npm run build

# --- 2. shoes-admin (native musl: alpine builds for its own arch) ---------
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
 && cp target/release/shoes-admin /shoes-admin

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
COPY --from=agent /shoes-admin /usr/local/bin/shoes-admin
COPY --from=shoes /shoes /usr/local/bin/shoes
COPY --from=shoes /licenses /usr/share/licenses/shoes
COPY deploy/docker-entrypoint-admin.sh /usr/local/bin/docker-entrypoint-admin.sh
# shoes binds the listener ports (including <1024) as a non-root user.
RUN apk add --no-cache libcap \
 && setcap cap_net_bind_service=+ep /usr/local/bin/shoes \
 && apk del libcap \
 && chmod 0755 /usr/local/bin/docker-entrypoint-admin.sh \
 && install -d -o 65532 -g 65532 -m 0700 /var/lib/shoes-admin \
 && install -d -o 65532 -g 65532 -m 0700 /etc/shoes
USER 65532:65532
VOLUME ["/var/lib/shoes-admin", "/etc/shoes"]
EXPOSE 8443
ENTRYPOINT ["/usr/local/bin/docker-entrypoint-admin.sh"]
