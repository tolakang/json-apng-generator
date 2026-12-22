# syntax=docker/dockerfile:1
# Multi-stage build: compile the single `janimate` binary (UI embedded), run it as a non-root user.
FROM rust:1-bookworm AS build
WORKDIR /src
# C toolchain for libwebp (libwebp-sys) is already in the rust image.
COPY Cargo.toml Cargo.lock rustfmt.toml ./
COPY crates ./crates
COPY web ./web
# The amd64 and arm64 builds run at the same time: lock the shared crate cache so they never unpack
# the same crate at once, and give each architecture its own target cache.
ARG TARGETARCH
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/src/target,id=janimate-target-${TARGETARCH} \
    cargo build --release --locked -p janimate-server && cp target/release/janimate /janimate

FROM debian:bookworm-slim
# fonts-dejavu-core lets SVG <text> render; tini reaps zombies and forwards signals.
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core tini \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home /nonexistent --shell /usr/sbin/nologin janimate \
    && mkdir -p /data && chown janimate /data
COPY --from=build /janimate /usr/local/bin/janimate
USER janimate
ENV JANIMATE_ADDR=0.0.0.0:8080 \
    JANIMATE_MAX_UPLOAD_MB=200 \
    JANIMATE_MAX_JOBS=2 \
    JANIMATE_TTL_MIN=60
# Accounts are off unless JANIMATE_DATA_DIR is set (use /data and mount a volume there).
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD ["janimate", "health", "--addr", "127.0.0.1:8080"]
# janimate finishes open downloads on SIGINT (ctrl-c); the default SIGTERM would cut them off.
STOPSIGNAL SIGINT
ENTRYPOINT ["/usr/bin/tini", "--", "janimate"]
CMD ["serve"]
