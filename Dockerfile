# Runs the GTAros multiplayer server on any container host (Fly.io, Railway, a VPS ...).
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY client client
COPY shared shared
COPY server server
COPY data data
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server/server.js"]
