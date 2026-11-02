# syntax=docker/dockerfile:1.7
# ON-SET API — multi-stage build. The container only serves: migrations run as
# a separate step before the new revision takes traffic (the Cloud Run migrate
# job runs `node_modules/.bin/prisma migrate deploy --schema=prisma/schema.prisma`
# against the session pooler), so instances never race each other on boot.

FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN pnpm prisma generate --schema=prisma/schema.prisma && pnpm build

FROM base AS runtime
ENV NODE_ENV=production
COPY package.json pnpm-lock.yaml ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile --prod && pnpm prisma generate --schema=prisma/schema.prisma
COPY --from=build /app/dist ./dist
RUN chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/v1/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Build identity for /v1/health/live (deploy passes --build-arg GIT_SHA=…;
# a runtime GIT_SHA env var overrides it).
ARG GIT_SHA=""
ENV GIT_SHA=${GIT_SHA}
CMD ["node", "dist/main.js"]
