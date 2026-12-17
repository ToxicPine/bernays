FROM oven/bun:1.4.5

WORKDIR /app

COPY package.json bun.lock tsconfig.json ./
COPY server ./server
COPY plugins ./plugins
COPY agents ./agents
COPY api ./api
COPY brief ./brief
COPY tests/package.json ./tests/

RUN bun install --frozen-lockfile --production --ignore-scripts

CMD ["bun", "api/src/main.ts"]
