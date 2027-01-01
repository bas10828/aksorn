FROM node:22-alpine
WORKDIR /app
COPY server.js ./
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
ENV PORT=8080 DATA_DIR=/data NODE_NO_WARNINGS=1
EXPOSE 8080
CMD ["node", "server.js"]
