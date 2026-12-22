# The demo web app (Fly). Build: fly deploy --remote-only
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY packages/cli/package.json packages/cli/
COPY web/package.json web/
RUN npm install --no-audit --no-fund
COPY web web
RUN npm run build -w web

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY packages/cli/package.json packages/cli/
COPY web/package.json web/
RUN npm install --omit=dev --no-audit --no-fund -w packages/cli -w web
COPY packages packages
COPY deploy/testnet.json deploy/live-code.json deploy/
COPY fixtures fixtures
COPY numbers.json* ./
COPY web/server.mjs web/api.mjs web/
COPY --from=build /app/web/dist web/dist
EXPOSE 8080
CMD ["node", "web/server.mjs"]
