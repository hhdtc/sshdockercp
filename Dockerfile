FROM node:24-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts \
    && install -d -m 0700 -o node -g node /var/lib/sshdockercp /var/lib/sshdockercp/uploads

COPY server.js ./
COPY lib/ ./lib/
COPY public/ ./public/

ENV NODE_ENV=production \
    DOCKPORT_BIND_ADDRESS=0.0.0.0 \
    DOCKPORT_DATA=/var/lib/sshdockercp

USER node
EXPOSE 3210
CMD ["node", "server.js"]
