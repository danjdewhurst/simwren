# Both targets use the same runtime and health check.
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime
ENV NODE_ENV=production
# The port mapping needs all interfaces. The control socket stays in the network namespace of the container.
ENV SIMWREN_HOST=0.0.0.0 SIMWREN_CONTROL=1
WORKDIR /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s --start-interval=1s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(async r => { if (!r.ok || (await r.json()).ok !== true) process.exitCode = 1 })"]

# Build the trusted checkout first. Dockerfile.dockerignore selects the runtime files.
FROM runtime AS examples
LABEL org.simwren.private-host="examples-v1"
COPY --chown=node:node LICENSE package.json ./
COPY --chown=node:node node_modules/ws/ node_modules/ws/
COPY --chown=node:node dist/ dist/
COPY --chown=node:node examples/ examples/
COPY --chown=node:node docs/assets/simwren.svg docs/assets/simwren.svg
COPY --chown=node:node deploy/health.json deploy/health.json
CMD ["node", "dist/deploy/serve.js"]

# The installed CLI creates a separate context containing only the staged application.
# This stays the last target, so a plain docker build works in a folder from deploy --output.
FROM runtime AS project
LABEL org.simwren.private-host="project-v1"
ENV SIMWREN_GAME=project
COPY --chown=node:node app/ ./
CMD ["node", "dist/deploy/project.js"]
