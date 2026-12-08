FROM node:22-alpine

WORKDIR /app

COPY package.json ./
COPY client/package.json ./client/package.json
COPY server/package.json ./server/package.json
COPY prisma.config.ts ./
COPY prisma ./prisma

RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npm install

COPY . .

RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npx prisma generate \
  && npm run build -w server

EXPOSE 5000

CMD ["npm", "run", "dev", "-w", "server"]
