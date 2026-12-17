# LCode 自建远程控制网关 (Relay-Only)
# 预编译单文件运行时 + Node 24 内置 SQLite，构建过程零 npm install / 零 GitHub / 零 npmjs 网络依赖。
FROM node:24-alpine

WORKDIR /app

COPY bundle-meta.json /app/builtin/bundle-meta.json
COPY THIRD-PARTY-NOTICES.md /app/builtin/THIRD-PARTY-NOTICES.md
COPY server /app/builtin/server
COPY public /app/builtin/public

RUN mkdir -p /data && chown -R node:node /app /data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    RELAY_BUILTIN_DIR=/app/builtin \
    RELAY_DATA_DIR=/data \
    RELAY_UPDATE_ORIGIN=https://code.lemon.vin \
    RELAY_AUTO_UPDATE=true

VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "/app/builtin/server/relay-bootstrap.cjs"]
