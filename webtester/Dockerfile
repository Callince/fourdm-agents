# WebTester+ — production image.
#
#   docker build -t webtester-plus .
#   docker run -d --name webtester -p 4940:4940 --shm-size=2g \
#     -e WT_HOST=0.0.0.0 -e WT_TOKEN=<long-random-secret> \
#     -v webtester-data:/app/data webtester-plus
#
# WT_TOKEN is required whenever WT_HOST is not a loopback address — the server
# refuses to start exposed without one. Chrome needs a large /dev/shm
# (--shm-size) or it crashes on heavy pages.
FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    WT_PYTHON=/usr/bin/python3 \
    WT_CHROME_BINARY=/usr/bin/chromium \
    CHROME_PATH=/usr/bin/chromium \
    NODE_ENV=production \
    PORT=4940

# Chromium + its matching chromedriver from Debian (versions always agree),
# Python for the Selenium harness, fonts so pages render as they do for
# visitors (Latin, Indic, CJK, emoji), and tini as PID 1 so Chrome processes
# are reaped.
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium chromium-driver python3 python3-pip python3-venv tini ca-certificates curl \
      fonts-liberation fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji fonts-indic \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN pip3 install --no-cache-dir --break-system-packages -r requirements.txt
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .

RUN useradd --create-home --uid 10001 webtester && mkdir -p /app/data && chown -R webtester /app
USER webtester

EXPOSE 4940
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD curl -fsS http://127.0.0.1:4940/api/health || exit 1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--max-http-header-size=262144", "server.js"]
