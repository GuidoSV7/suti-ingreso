FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c AS base

FROM base AS compilar
WORKDIR /home/node
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node tsconfig.json ./
COPY --chown=node:node src/ ./src/
RUN npm run build

FROM base AS ejecutar
WORKDIR /aplicacion
# El manifiesto conserva las referencias del ejemplo a las exportaciones del paquete.
COPY --from=compilar /home/node/package.json ./
COPY --from=compilar /home/node/dist/ ./dist/
COPY ejemplo/servidor.mjs ejemplo/http.mjs ejemplo/index.html ejemplo/pagina.mjs ./ejemplo/
USER node
CMD ["node", "ejemplo/servidor.mjs"]
