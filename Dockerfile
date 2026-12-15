# syntax=docker/dockerfile:1
# Multi-stage build: compile the single `framecraft` binary (UI embedded), run it as a non-root user.
FROM rust:1-bookworm AS build
WORKDIR /src
# C toolchain for libwebp (libwebp-sys) is already in the rust image.
COPY Cargo.toml Cargo.lock rustfmt.toml ./
COPY crates ./crates
COPY web ./web
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p framecraft-server && cp target/release/framecraft /framecraft

FROM debian:bookworm-slim
# fonts-dejavu-core lets SVG <text> render; tini reaps zombies and forwards signals.
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core tini \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home /nonexistent --shell /usr/sbin/nologin framecraft \
    && mkdir -p /data && chown framecraft /data
COPY --from=build /framecraft /usr/local/bin/framecraft
USER framecraft
ENV FRAMECRAFT_ADDR=0.0.0.0:8080 \
    FRAMECRAFT_MAX_UPLOAD_MB=200 \
    FRAMECRAFT_MAX_JOBS=2 \
    FRAMECRAFT_TTL_MIN=60
# Accounts are off unless FRAMECRAFT_DATA_DIR is set (use /data and mount a volume there).
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD ["framecraft", "health", "--addr", "127.0.0.1:8080"]
ENTRYPOINT ["/usr/bin/tini", "--", "framecraft"]
CMD ["serve"]
