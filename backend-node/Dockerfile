FROM node:24-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY prisma ./prisma
COPY scripts ./scripts
RUN npm run prisma:sync-pg && npx prisma generate --schema=prisma/schema.postgresql.prisma

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

ENV NODE_ENV=production

RUN addgroup -S app && adduser -S app -G app && mkdir -p /app/private_media && chown -R app:app /app
USER app

EXPOSE 8000
CMD ["sh", "-c", "export POSTGRES_URL=\"${POSTGRES_URL:-$DATABASE_URL}\" && npx prisma db push --schema=prisma/schema.postgresql.prisma && node dist/server.js"]
