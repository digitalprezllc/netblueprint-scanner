# Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
FROM node:24-alpine AS build
ARG NPM_TOKEN
WORKDIR /app
COPY . .
FROM node:24-alpine
ENV NODE_ENV=production PORT=3000
EXPOSE 3000/tcp
CMD ["node", "server.js"]
