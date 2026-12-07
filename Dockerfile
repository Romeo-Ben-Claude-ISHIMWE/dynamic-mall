# Runs Dynamic Mall on any Docker host (Railway, Fly.io, a VPS…).
# Mount a volume at /var/data so the database and photos survive restarts.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    DATABASE_PATH=/var/data/mall.db \
    UPLOAD_DIR=/var/data/uploads \
    SEED_DEMO=false \
    PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
# Runs as the container's default user so it can write to a disk mounted at /var/data
# (mounted disks on Render and Railway belong to root, which a restricted user cannot write to).
RUN mkdir -p /var/data/uploads
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
