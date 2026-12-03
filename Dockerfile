# syntax=docker/dockerfile:1
#
# Casual PDF, self-hosted web app: the site at /, the editor at /app/.
# Static files only, served by nginx-unprivileged (uid 101, port 8080).
#
#   docker build -t casual-pdf .
#   docker run --rm -p 8080:8080 casual-pdf          # http://localhost:8080/app/
#
# Runtime settings (collab / convert servers) come from CASUAL_PDF_* env vars,
# see docker/web/40-casual-pdf-config.sh and docs/SELF-HOSTING in README.md.
#
# Licences: the image holds our Apache-2.0 build plus its bundled MIT/Apache/BSD
# dependencies and OFL-1.1 fonts (packages/pdf-sdk/THIRD_PARTY_LICENSES.md),
# on nginx (BSD-2-Clause) / Alpine. No LibreOffice or veraPDF: those live in
# the separate conversion stack (services/convert).

# ---- build (runs on the build host's arch; the output is arch-independent) ----
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
ARG SITE_URL=https://pdf.casualoffice.org/
ENV PNPM_HOME=/pnpm CI=true OFFLINE=1
RUN corepack enable
WORKDIR /src

# Manifests first so the dependency layer caches across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/site/package.json apps/site/
COPY apps/desktop/package.json apps/desktop/
COPY packages/pdf-sdk/package.json packages/pdf-sdk/
COPY vendor/design-system vendor/design-system
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @casual-pdf/web... --filter @casual-pdf/site...

COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
COPY apps/site apps/site
RUN PAGES_BASE=/app/ pnpm -C apps/web run build \
 && SITE_BASE=/ SITE_URL="$SITE_URL" pnpm -C apps/site run build \
 && mkdir -p /out \
 && cp -r apps/site/dist/. /out/ \
 && cp -r apps/web/dist /out/app
COPY LICENSE NOTICE /out/

# ---- runtime ----
FROM nginxinc/nginx-unprivileged:1.29-alpine@sha256:0c79d56aee561a1d81c63f00eee5fb5fe29279560cdc55e91425133104c7fbe6
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Casual PDF" \
      org.opencontainers.image.description="Self-hosted Casual PDF: PDF editor (/app/) and site (/). Static files on nginx." \
      org.opencontainers.image.source="https://github.com/CasualOffice/pdf" \
      org.opencontainers.image.url="https://pdf.casualoffice.org" \
      org.opencontainers.image.documentation="https://github.com/CasualOffice/pdf#install" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.vendor="Casual Office" \
      org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.revision="$REVISION"

COPY docker/web/default.conf /etc/nginx/conf.d/default.conf
COPY docker/web/headers-common.conf docker/web/headers-app.conf docker/web/headers-site.conf /etc/nginx/casual-pdf/
COPY --chmod=755 docker/web/40-casual-pdf-config.sh /docker-entrypoint.d/40-casual-pdf-config.sh
COPY --from=build /out /usr/share/nginx/html

# Settings: CASUAL_PDF_COLLAB_URL, CASUAL_PDF_COLLAB_ALLOWED_ORIGINS,
# CASUAL_PDF_CONVERT_URL, CASUAL_PDF_CONVERT_TOKEN, CASUAL_PDF_CROSS_ORIGIN_ISOLATION
# (all optional; see 40-casual-pdf-config.sh).
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
