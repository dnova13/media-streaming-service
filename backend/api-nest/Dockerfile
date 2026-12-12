FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
# bash: docker-compose.yml의 상태 확인 명령을 Spring 버전과 함께 쓰기 위해
RUN apk add --no-cache bash && adduser -D -u 10001 app && mkdir -p /app/keys /data/storage && chown -R app /app /data
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER app
EXPOSE 8080
CMD ["node", "dist/main.js"]
