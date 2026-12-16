FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
COPY scripts/build-ui.mjs ./scripts/build-ui.mjs
RUN npm run build && find dist -name "*.test.js" -delete && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-alpine
LABEL org.opencontainers.image.source="https://github.com/xichenx/qq-mcp"
RUN apk add --no-cache chromium font-wqy-zenhei && mkdir -p /home/node/.qq-mcp && chown node:node /home/node/.qq-mcp && chmod 700 /home/node/.qq-mcp
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server.js package.json ./
ENV NODE_ENV=production QZONE_BROWSER_PATH=/usr/bin/chromium QQ_MCP_BIND=0.0.0.0 PORT=8789
USER node
EXPOSE 8789
CMD ["node", "server.js", "remote"]
