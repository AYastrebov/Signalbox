# syntax=docker/dockerfile:1

# ─── Builder ───
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS builder

WORKDIR /app
COPY frontend/package*.json ./
RUN npm ci

COPY frontend/ .
# The mock hub imports the editor schema from the repo root (../../../schema
# from src/mock/), and vue-tsc type-checks it.
COPY schema/ /schema/

# Build-time placeholders for runtime-config substitution
ENV VITE_MOCK=false
ENV VITE_API_URL=
ENV VITE_AUTH_MODE=

RUN npm run build

# ─── Runtime ───
FROM nginx:1.29-alpine@sha256:5616878291a2eed594aee8db4dade5878cf7edcb475e59193904b198d9b830de AS runtime

COPY nginx.conf /etc/nginx/nginx.conf
COPY docker-entrypoint.sh /docker-entrypoint.sh
COPY config.json.template /etc/nginx/templates/config.json.template
RUN chmod +x /docker-entrypoint.sh

COPY --from=builder /app/dist /usr/share/nginx/html

HEALTHCHECK CMD wget -q -O- http://localhost/ || exit 1

ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
