# syntax=docker/dockerfile:1
FROM node:24-trixie-slim AS ui
WORKDIR /ui
RUN apt-get update && apt-get install -y --no-install-recommends zip
COPY webui/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY webui/ ./
RUN npm run build && cd dist && zip -qr /webui.zip .

FROM rust:1.100.1-trixie AS server
RUN apt-get update && apt-get install -y --no-install-recommends cmake libclang-dev
WORKDIR /src
COPY server/ ./
ARG BUILD_JOBS=2
ENV CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -j "$BUILD_JOBS" -p mailnora --features postgres && \
    cp target/release/mailnora /mailnora

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libcap2-bin && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd -g 2000 mailnora && useradd -u 2000 -g 2000 -M -s /usr/sbin/nologin mailnora && \
    install -d -o 2000 -g 2000 -m 0750 /etc/mailnora /var/lib/mailnora /var/log/mailnora
COPY --from=server --chmod=0755 /mailnora /usr/local/bin/mailnora
COPY --from=ui /webui.zip /usr/local/share/mailnora/webui.zip
RUN ln -s /var/lib/mailnora /var/lib/stalwart && ln -s /var/log/mailnora /var/log/stalwart && \
    setcap cap_net_bind_service=+ep /usr/local/bin/mailnora
ENV MAILNORA_WEBUI_PATH=/usr/local/share/mailnora/webui.zip
WORKDIR /var/lib/mailnora
USER 2000:2000
HEALTHCHECK --interval=30s --timeout=6s --start-period=90s --retries=3 \
    CMD curl -fsS --max-time 5 http://127.0.0.1:8080/healthz/ready || exit 1
ENTRYPOINT ["/usr/local/bin/mailnora"]
CMD ["--config", "/etc/mailnora/config.json"]
