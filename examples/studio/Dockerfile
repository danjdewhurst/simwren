FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime
ENV NODE_ENV=production
# The port mapping needs all interfaces. The control socket stays in the network namespace of the container.
ENV SIMWREN_HOST=0.0.0.0 SIMWREN_CONTROL=1
WORKDIR /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s --start-interval=1s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(async r => { if (!r.ok || (await r.json()).ok !== true) process.exitCode = 1 })"]
LABEL org.simwren.private-host="project-v1"
ENV SIMWREN_GAME=project
COPY --chown=node:node . ./
COPY --chown=node:node deploy/control.js dist/deploy/control.js
CMD ["node", "examples/studio/private.js"]
