FROM node:22-alpine

WORKDIR /app

COPY relay-server/package.json ./relay-server/package.json
RUN cd /app/relay-server && npm install --omit=dev

COPY lib/tunnel-crypto.mjs ./lib/tunnel-crypto.mjs
COPY lib/highlight-assets.mjs ./lib/highlight-assets.mjs
COPY lib/preview-assets.mjs ./lib/preview-assets.mjs
COPY relay-server/auth-store.mjs ./relay-server/auth-store.mjs
COPY relay-server/admin-auth.mjs ./relay-server/admin-auth.mjs
COPY relay-server/admin-setup.mjs ./relay-server/admin-setup.mjs
COPY lib/share-policy.mjs ./lib/share-policy.mjs
COPY relay-server/share-store.mjs ./relay-server/share-store.mjs
COPY relay-server/share-manager.mjs ./relay-server/share-manager.mjs
COPY relay-server/portal.html ./relay-server/portal.html
COPY relay-server/admin.html ./relay-server/admin.html
COPY relay-server/server.mjs ./relay-server/server.mjs
COPY relay-server/static ./relay-server/static

WORKDIR /app/relay-server
EXPOSE 8790
ENV NODE_ENV=production
ENV RELAY_BIND_HOST=0.0.0.0
ENV RELAY_PORT=8790
ENV RELAY_STATIC_DIR=/app/relay-server/static

CMD ["node", "server.mjs"]
