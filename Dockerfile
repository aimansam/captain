# Tool versions are global so the final image can report them (System page); the release workflow
# sets CAPTAIN_VERSION from the tag.
ARG TRIVY_VERSION=0.76.2
ARG COPA_VERSION=0.15.1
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
ARG TRIVY_SHA256_AMD64=bc0fc726e017b8927a62b2d3531d7a84ee01769daf5c99ed866dced54089fdbf
ARG TRIVY_SHA256_ARM64=ab9d51f86e6a5fb936f605faff6b593ac51bc378fff4d3e8b9d58358b9c367c3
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
ARG COPA_SHA256_AMD64=569efe826e1ad80fe1fb4c284cfc41cb2834f3d7dce2518263365428f30770dd
ARG COPA_SHA256_ARM64=a4c0211a59f0722409baaf1950699936ea4c4ce5dc4ef0926446085215760be9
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
RUN apk add --no-cache docker-cli docker-cli-compose docker-cli-buildx
COPY --from=trivy /usr/local/bin/trivy /usr/local/bin/trivy
COPY --from=copa /usr/local/bin/copa /usr/local/bin/copa
RUN mkdir -p /data
WORKDIR /app
ARG TRIVY_VERSION
ARG COPA_VERSION
ENV NODE_ENV=production WEB_DIR=/app/web-dist DATA_DIR=/data \
    TRIVY_VERSION=$TRIVY_VERSION COPA_VERSION=$COPA_VERSION
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --omit=optional
COPY server/src ./src
COPY --from=web /web/dist ./web-dist
# Last, so a new version doesn't invalidate the layers above.
ARG CAPTAIN_VERSION
ENV CAPTAIN_VERSION=$CAPTAIN_VERSION
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.js"]
