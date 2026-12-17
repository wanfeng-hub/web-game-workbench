FROM node:22-bookworm-slim

# git：启动时拉取仓库 + 运行时自更新；curl：健康检查
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && git config --system --add safe.directory '*'

ENV NODE_ENV=production \
    PORT=3000 \
    APP_DIR=/app \
    BRANCH=main \
    AUTO_UPDATE=1

WORKDIR /app

# 先装依赖（利用构建缓存），再拷贝源码
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

COPY . .
RUN chmod +x scripts/*.sh

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=4s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/health" || exit 1

# 若运行环境提供 REPO_URL，会在启动时 clone/reset 到最新代码；否则直接运行镜像内置源码
CMD ["sh", "scripts/start.sh"]
