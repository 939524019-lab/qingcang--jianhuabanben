FROM node:24-alpine

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    DATA_DIR=/data

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY server.js ./
COPY server ./server
COPY shared ./shared
COPY public ./public

RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 4173

CMD ["node", "server.js"]
