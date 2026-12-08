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
FROM nginx:1.31-alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae AS runtime

COPY nginx.conf /etc/nginx/nginx.conf
COPY docker-entrypoint.sh /docker-entrypoint.sh
COPY config.json.template /etc/nginx/templates/config.json.template
RUN chmod +x /docker-entrypoint.sh

COPY --from=builder /app/dist /usr/share/nginx/html

HEALTHCHECK CMD wget -q -O- http://localhost/ || exit 1

ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
