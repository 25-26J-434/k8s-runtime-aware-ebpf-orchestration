FROM node:20 AS builder

WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm ci

# Build the app
COPY . .
RUN npm run build

# Production image
FROM nginx:1.27-alpine

COPY --from=builder /app/dist /usr/share/nginx/html

# nginx renders /etc/nginx/templates/*.template into /etc/nginx/conf.d/ with envsubst at start.
COPY docker/default.conf.template /etc/nginx/templates/default.conf.template
COPY docker/40-kerneleye-config.sh /docker-entrypoint.d/40-kerneleye-config.sh
RUN chmod +x /docker-entrypoint.d/40-kerneleye-config.sh

# Where nginx proxies /api, /ws and /metrics (the daemon Service). The Helm chart sets this.
ENV KERNELEYE_API_UPSTREAM=ebpf-daemon:8080
# "" = browser uses same origin (via the proxy above). Set a URL to call the API directly.
ENV KERNELEYE_API_BASE=""
ENV KERNELEYE_CLUSTER_NAME=""

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
