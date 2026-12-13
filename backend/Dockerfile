ARG NODE_VERSION=26.13.0
FROM node:${NODE_VERSION}-slim AS base

WORKDIR /app
ENV NODE_ENV=production

FROM base AS build

RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y build-essential node-gyp openssl pkg-config python-is-python3

COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY . .

RUN DIRECT_URL="postgresql://build:build@localhost:5432/build" \
    DATABASE_URL="postgresql://build:build@localhost:5432/build" \
    npx prisma generate

FROM base AS production

RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y openssl && \
    rm -rf /var/lib/apt/lists/*

COPY --from=build /app /app

EXPOSE 4000

CMD ["npm", "run", "start"]