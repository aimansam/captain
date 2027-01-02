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

# Trivy (vulnerability scanner) and copa (patches an image's OS packages) are built from source at
# pinned release commits, with this stage's Go and the newest stable golang.org/x modules, so their
# Go security fixes reach the image without waiting for a new Trivy or copa release; the daily
# rebuild pulls a fresh Go patch release. Runs on the build host and cross-compiles.
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS tools
ARG TARGETOS
ARG TARGETARCH
ARG TRIVY_VERSION
ARG TRIVY_COMMIT=4443afacf0ed5869ea54462418ba06d9aaecdc0d
ARG COPA_VERSION
ARG COPA_COMMIT=52ed9252ec74b0efe4fd91779f942c4cf109c91c
# Extra modules to raise when a scan finds a fixable one outside golang.org/x, as
# space-separated module@version (for example github.com/klauspost/compress@v1.20.2).
ARG TRIVY_UPGRADES=
ARG COPA_UPGRADES=
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
RUN apk add --no-cache git
COPY scripts/build-go-tool.sh /usr/local/bin/build-go-tool
RUN --mount=type=cache,target=/go/pkg/mod,sharing=locked --mount=type=cache,target=/root/.cache/go-build,sharing=locked \
    GOOS="$TARGETOS" GOARCH="$TARGETARCH" UPGRADES="$TRIVY_UPGRADES" sh /usr/local/bin/build-go-tool \
      https://github.com/aquasecurity/trivy "v$TRIVY_VERSION" "$TRIVY_COMMIT" ./cmd/trivy /out/trivy \
      "-X github.com/aquasecurity/trivy/pkg/version/app.ver=$TRIVY_VERSION"
RUN --mount=type=cache,target=/go/pkg/mod,sharing=locked --mount=type=cache,target=/root/.cache/go-build,sharing=locked \
    GOOS="$TARGETOS" GOARCH="$TARGETARCH" UPGRADES="$COPA_UPGRADES" sh /usr/local/bin/build-go-tool \
      https://github.com/project-copacetic/copacetic "v$COPA_VERSION" "$COPA_COMMIT" . /out/copa \
      "-X main.version=$COPA_VERSION -X github.com/project-copacetic/copacetic/pkg/version.GitVersion=v$COPA_VERSION -X github.com/project-copacetic/copacetic/pkg/version.GitCommit=$COPA_COMMIT"

FROM node:26-alpine
LABEL org.opencontainers.image.title="Captain" \
      org.opencontainers.image.description="Ship secure Docker containers: find vulnerable packages and risky settings in the containers you build and run, and fix them in the same place." \
      org.opencontainers.image.source="https://github.com/aimansam/captain" \
      org.opencontainers.image.licenses="MIT"
# Upgrade the base image's packages too, so a rebuild picks up Alpine fixes the base image
# doesn't have yet.
# openssl makes the certificate Captain serves HTTPS with (HTTPS=true).
RUN apk upgrade --no-cache && apk add --no-cache docker-cli docker-cli-compose docker-cli-buildx openssl
COPY --from=tools /out/trivy /out/copa /usr/local/bin/
RUN trivy --version && copa --version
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
