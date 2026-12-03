# Casual PDF conversion API (Apache-2.0). Our code is plain Node with no npm
# dependencies. LibreOffice (MPL-2.0) is installed as a separate executable that
# the API runs as a child process for PDF → Word / PowerPoint only — it is not
# linked into anything. Office → PDF, HTML/Markdown/URL → PDF and PDF/A run in the
# separate Gotenberg container; validation in the separate veraPDF container.
FROM node:22-bookworm-slim

# Build with --build-arg INSTALL_OFFICE=0 for a small image without PDF → Word/PowerPoint.
ARG INSTALL_OFFICE=1
RUN if [ "$INSTALL_OFFICE" = "1" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends \
           libreoffice-writer-nogui libreoffice-impress-nogui libreoffice-draw-nogui \
           fonts-liberation fonts-dejavu-core \
      && rm -rf /var/lib/apt/lists/*; \
    fi

WORKDIR /app
COPY package.json openapi.json ./
COPY src ./src

ENV NODE_ENV=production PORT=8090 CONVERT_OFFICE=${INSTALL_OFFICE}
USER node
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--experimental-strip-types", "--no-warnings", "src/main.ts"]
