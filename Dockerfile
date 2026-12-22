# syntax=docker/dockerfile:1

# ─── Builder ───
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS builder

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
FROM nginx:1.31-alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8 AS runtime

COPY nginx.conf /etc/nginx/nginx.conf
COPY docker-entrypoint.sh /docker-entrypoint.sh
COPY config.json.template /etc/nginx/templates/config.json.template
RUN chmod +x /docker-entrypoint.sh

COPY --from=builder /app/dist /usr/share/nginx/html

HEALTHCHECK CMD wget -q -O- http://localhost/ || exit 1

ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
