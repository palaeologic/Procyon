# The whole image is the files that packaging/prepare.py collected. Nothing is downloaded or
# run while it is built. See packaging/README.md. Needs BuildKit, which sets TARGETARCH.

FROM scratch AS runtime
ARG TARGETARCH
COPY .local/oci/linux-${TARGETARCH}/ /
COPY .local/oci/common/ /
# Bun would otherwise try to write compiled code to a cache folder.
ENV HOME=/tmp BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
WORKDIR /app
USER 65532:65532
# Bun must not install packages or read .env files by itself.
ENTRYPOINT ["/bun", "--no-install", "--no-env-file"]

# Synthetic data and one-time sign-in links. Never for real data.
FROM runtime AS demo
COPY .local/oci/demo/ /app/server/
EXPOSE 8061
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 CMD ["/bun", "/app/health.js", "8061"]
CMD ["/app/server/demo.js", "--container"]

# A real deployment. It doesn't contain the demo. The last stage is what a plain build makes.
FROM runtime AS host
COPY .local/oci/host/ /app/server/
EXPOSE 8060
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD ["/bun", "/app/health.js"]
CMD ["/app/server/host.js"]
