FROM oven/bun:1.5.0-slim

WORKDIR /app

# Install dependencies first agar layer cache efisien saat source berubah
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Copy source aplikasi
COPY --chown=bun:bun . .

ENV NODE_ENV=production
ENV PORT=5678

EXPOSE 5678

USER bun

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||5678)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "run", "src/index.ts"]
