# Tool versions are global so the final image can report them (System page); the release workflow
# sets CAPTAIN_VERSION from the tag.
ARG TRIVY_VERSION=0.77.0
ARG COPA_VERSION=0.16.0
ARG CAPTAIN_VERSION=

FROM --platform=$BUILDPLATFORM node:26-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# Trivy (vulnerability scanner), pinned by version and sha256. Runs on the build host; only downloads.
FROM --platform=$BUILDPLATFORM alpine:3.25 AS trivy
ARG TARGETARCH
ARG TRIVY_VERSION
ARG TRIVY_SHA256_AMD64=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6
ARG TRIVY_SHA256_ARM64=fd74c0251b136a68532f1cdbe38c3a52c2da1b4f11b0b81f643babfbc36ca595
RUN apk add --no-cache curl \
 && case "$TARGETARCH" in \
      amd64) A=64bit; SUM="$TRIVY_SHA256_AMD64" ;; \
      arm64) A=ARM64; SUM="$TRIVY_SHA256_ARM64" ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && F="trivy_${TRIVY_VERSION}_Linux-${A}.tar.gz" \
 && curl -fsSL -o "/tmp/$F" "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/$F" \
 && echo "$SUM  /tmp/$F" | sha256sum -c - \
 && tar -xzf "/tmp/$F" -C /usr/local/bin trivy

# Copacetic (copa) patches OS packages of an image without a Dockerfile; pinned the same way.
FROM --platform=$BUILDPLATFORM alpine:3.25 AS copa
ARG TARGETARCH
ARG COPA_VERSION
ARG COPA_SHA256_AMD64=49fcebeaf5456b7aaaf9f9d2d03d89601e87138107d6567dd1e7b19ad81fa196
ARG COPA_SHA256_ARM64=e19d15468226f26c651b34c66a51a941c6edf691261d7022ff55b23677c2cdf6
RUN apk add --no-cache curl \
 && case "$TARGETARCH" in \
      amd64) SUM="$COPA_SHA256_AMD64" ;; \
      arm64) SUM="$COPA_SHA256_ARM64" ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && F="copa_${COPA_VERSION}_linux_${TARGETARCH}.tar.gz" \
 && curl -fsSL -o "/tmp/$F" "https://github.com/project-copacetic/copacetic/releases/download/v${COPA_VERSION}/$F" \
 && echo "$SUM  /tmp/$F" | sha256sum -c - \
 && tar -xzf "/tmp/$F" -C /usr/local/bin copa

FROM node:26-alpine
LABEL org.opencontainers.image.title="Captain" \
      org.opencontainers.image.description="Secure your Docker containers: audit risky settings, scan images for vulnerabilities, and manage everything from one small dashboard." \
      org.opencontainers.image.source="https://github.com/aimansam/captain" \
      org.opencontainers.image.licenses="MIT"
# Upgrade the base image's packages too, so a rebuild picks up Alpine fixes the base image
# doesn't have yet.
RUN apk upgrade --no-cache && apk add --no-cache docker-cli docker-cli-compose docker-cli-buildx
COPY --from=trivy /usr/local/bin/trivy /usr/local/bin/trivy
COPY --from=copa /usr/local/bin/copa /usr/local/bin/copa
RUN mkdir -p /data
WORKDIR /app
ARG TRIVY_VERSION
ARG COPA_VERSION
ENV NODE_ENV=production WEB_DIR=/app/web-dist DATA_DIR=/data \
    TRIVY_VERSION=$TRIVY_VERSION COPA_VERSION=$COPA_VERSION
COPY server/package.json server/package-lock.json ./
# npm is only needed to install; Captain never runs it, so it and its dependencies don't ship.
RUN npm ci --omit=dev --omit=optional \
 && rm -rf /root/.npm /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY server/src ./src
COPY --from=web /web/dist ./web-dist
# Last, so a new version doesn't invalidate the layers above.
ARG CAPTAIN_VERSION
ENV CAPTAIN_VERSION=$CAPTAIN_VERSION
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.js"]
