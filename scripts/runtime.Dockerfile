FROM alpine:3.23 AS runtime
WORKDIR /app
ENV HOST=0.0.0.0 PORT=4180 DATA_DIR=/app/data
RUN apk add --no-cache ca-certificates && mkdir -p /app/data && chmod 0700 /app/data && chown 1000:1000 /app/data
COPY dist ./dist
COPY install.html start.sh ./
COPY bin ./bin
RUN chmod 0555 start.sh bin/oswiigo-linux-*
USER 1000:1000
EXPOSE 4180
CMD ["./start.sh"]
