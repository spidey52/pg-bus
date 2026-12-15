# syntax=docker/dockerfile:1
# pg-bus server image (spidey52/pg-bus). Bun runs the TypeScript directly.
#   API + UI (the default command):   bun src/api.ts          PORT (default 4024)
#   database (every release, FIRST):  bun src/db/migrate.ts   the only step that changes the database

FROM oven/bun:1.3.2-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.3.2-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
	PORT=4024
COPY package.json bun.lock tsconfig.json ./
COPY --from=deps /app/node_modules ./node_modules
# src holds the migrations (src/db/migrations) and the UI (src/ui), read at run time
COPY src ./src
USER bun
EXPOSE 4024
CMD ["bun", "run", "src/api.ts"]
