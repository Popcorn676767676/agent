FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build:container

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN apt-get update -o APT::Update::Error-Mode=any && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/*
# Optional compiler peers and package managers are not used by the built server.
RUN npm ci --omit=dev --omit=peer && npm cache clean --force \
    && rm -rf /usr/local/lib/node_modules/npm /opt/yarn-* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg
# npm retains this devOptional compiler through viem's optional peer metadata.
# The bundled runtime uses viem's JavaScript exports, not its type checker.
RUN rm -rf /app/node_modules/typescript /app/node_modules/@typescript \
    && rm -f /app/node_modules/.bin/tsc
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY --from=build /app/db ./db
COPY --from=build /app/config ./config
USER node
EXPOSE 3001
CMD ["node", "dist-server/main.mjs"]
