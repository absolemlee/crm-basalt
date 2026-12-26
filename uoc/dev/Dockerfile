FROM node:24-bookworm
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV DATABASE_URL=mongodb://mongo:27017/uoc_dev?replicaSet=uocdev
RUN npx --no-install prisma generate
EXPOSE 3000
