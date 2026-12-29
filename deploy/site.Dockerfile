FROM node:22-alpine AS build
WORKDIR /src
COPY web/package.json web/package-lock.json web/
COPY control/package.json control/package-lock.json control/
RUN (cd web && npm ci --no-audit --no-fund) && (cd control && npm ci --no-audit --no-fund)
COPY city city
COPY scene scene
COPY sim sim
COPY web web
COPY control control
RUN (cd web && npm run build) & a=$!; (cd control && npm run build) & b=$!; wait $a && wait $b

# Runs as a plain user, not as root.
FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/headers.conf /etc/nginx/headers.conf
COPY --from=build /src/web/dist /usr/share/nginx/html
COPY --from=build /src/control/dist/control/browser /usr/share/nginx/html/control
