# Dockerfile — Multi-stage production build for Contra (Cloud Run / Colima / Docker).
# Build from the repository root:
#   docker build -f apps/web/Dockerfile -t contra .
#   docker run --rm -p 8080:8080 contra

FROM node:22-alpine AS builder
WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/
COPY apps/web/package.json ./apps/web/
RUN npm ci

# Copy source and canonical sample CSVs
COPY packages/core ./packages/core
COPY samples ./samples
COPY apps/web ./apps/web

RUN npm -w @contra/web run build

FROM nginx:1.27-alpine AS runtime
RUN rm -f /etc/nginx/conf.d/default.conf
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

# Run non-root compatible permissions for Cloud Run / Colima
RUN chown -R nginx:nginx /usr/share/nginx/html /var/cache/nginx /var/log/nginx \
    && touch /var/run/nginx.pid && chown nginx:nginx /var/run/nginx.pid

USER nginx
EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]
