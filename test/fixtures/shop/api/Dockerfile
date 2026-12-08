# Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
FROM node:24-alpine
WORKDIR /app
COPY package.json .
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc \
    npm ci --omit=dev
COPY . .
EXPOSE 4000
CMD ["node", "index.js"]
