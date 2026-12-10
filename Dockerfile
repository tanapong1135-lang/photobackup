ARG BUILD_FROM=ghcr.io/home-assistant/base:3.21
FROM ${BUILD_FROM}

RUN apk add --no-cache nodejs

WORKDIR /app
COPY server/package.json /app/package.json
COPY server/src /app/src
COPY server/public /app/public

COPY run.sh /run.sh
RUN chmod a+x /run.sh

EXPOSE 8099
CMD [ "/run.sh" ]
