# Build context: BHWcrewOS-latest. No full-site directory or credentials are copied.
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app/cloud/crewhq-preview
COPY cloud/crewhq-preview/package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY cloud/crewhq-preview/*.mjs ./
COPY bhw-positive-ana.html /app/bhw-positive-ana.html
COPY assets/positive-ana-icap.js assets/positive-ana-differential.js /app/assets/
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
