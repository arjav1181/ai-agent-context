FROM oven/bun:1 AS builder

WORKDIR /app

# Prisma's query engine needs OpenSSL present when generating and at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
COPY prisma ./prisma/

RUN bun install --frozen-lockfile

COPY . .

RUN DATABASE_URL="postgresql://postgres:postgres@localhost:5432/discord_bot?schema=public" bunx prisma generate

FROM oven/bun:1 AS runner

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 1001 nodejs \
    && useradd -u 1001 -g nodejs -m nodejs

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/bun.lock ./bun.lock
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/src ./src
COPY --from=builder /app/index.js ./index.js

USER nodejs

ENV NODE_ENV=production

EXPOSE 3000

CMD ["bun", "run", "src/index.js"]
