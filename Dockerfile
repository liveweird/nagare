# syntax=docker/dockerfile:1
FROM debian:13-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS toolchain
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates clang-18 curl git lld-18 llvm-18 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 blood \
    && install -d -o blood -g blood /cache /out /work/server
COPY --chown=blood:blood docker/blood/install.sh /home/blood/install.sh
COPY --chown=blood:blood docker/blood/compiler.sha256 /home/blood/compiler.sha256
USER blood
ARG TARGETARCH
RUN printf '%s  %s\n' 274a4dcb8b763c0f565110f77aa764f26b1d46dd071cbed569ecf195ede8adb3 /home/blood/install.sh \
    | sha256sum -c - \
    && set -eu \
    && version=0.0.28 \
    && case "$TARGETARCH" in \
        amd64) host=linux-x86_64 ;; \
        arm64) host=linux-arm64 ;; \
        *) echo "Unsupported Blood compiler architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && archive=$(mktemp) \
    && trap 'rm -f -- "$archive"' EXIT \
    && curl -q --proto '=https' --tlsv1.2 -fsSL --connect-timeout 30 --max-time 600 --retry 3 \
        --max-filesize 536870912 -o "$archive" \
        "https://github.com/anomalyco/blood/releases/download/v$version/blood-$version-$host.tar.gz" \
    && sh /home/blood/install.sh --version "$version" --archive "$archive" --checksums /home/blood/compiler.sha256
ENV PATH=/home/blood/.blood/bin:$PATH \
    BLOOD_CC=/usr/bin/clang-18 \
    BLOOD_CACHE_DIR=/cache/blood
WORKDIR /work/server

FROM toolchain AS blood-source
COPY --chown=blood:blood server/ ./

FROM blood-source AS blood-check
RUN --mount=type=cache,target=/cache/blood,uid=1000,gid=1000,sharing=locked \
    blood pkg fetch && blood check && blood lint --dead && blood test

FROM blood-source AS blood-build
RUN --mount=type=cache,target=/cache/blood,uid=1000,gid=1000,sharing=locked \
    blood pkg fetch && blood build --release nagare_api.main -o /out/nagare-api

FROM debian:13-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS api
COPY --from=blood-build /out/nagare-api /usr/local/bin/nagare-api
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/nagare-api"]

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS node-base
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    SCARF_ANALYTICS=false

FROM node-base AS web-deps
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
COPY openapi/ /src/openapi/

FROM web-deps AS web-check
RUN npm test && npm run build

FROM web-deps AS web-build
RUN npm run build

FROM node-base AS edge-deps
WORKDIR /src/edge
COPY edge/package*.json ./
RUN npm ci
COPY edge/ ./
COPY openapi/ /src/openapi/

FROM edge-deps AS edge-check
RUN npm run check && npm test && npm run build

FROM edge-deps AS edge-build
RUN npm run build && npm prune --omit=dev

FROM node-base AS gateway
ENV NODE_ENV=production NAGARE_WEB_ROOT=/app/web
WORKDIR /app
COPY --from=edge-build /src/edge/package*.json ./
COPY --from=edge-build /src/edge/node_modules ./node_modules
COPY --from=edge-build /src/edge/dist ./dist
COPY --from=web-build /src/web/dist /app/web
USER node
EXPOSE 8080
CMD ["npm", "start"]

FROM python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e AS launcher-check
WORKDIR /app/scripts
COPY scripts/agent-run.py scripts/test_agent_run.py ./
USER 10001:10001
RUN --network=none python3 -B test_agent_run.py

FROM mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199 AS integration
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app/tests
COPY tests/package*.json ./
RUN npm ci
COPY --from=web-deps /src/web/node_modules/typescript/ ./node_modules/typescript/
COPY web/src/api.ts web/src/types.ts /app/web-client/
COPY tests/ ./
COPY openapi/ /app/openapi/
USER pwuser
