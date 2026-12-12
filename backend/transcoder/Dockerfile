FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/transcoder ./cmd/transcoder

FROM alpine:3.22
RUN apk add --no-cache ffmpeg ca-certificates && adduser -D -u 10001 app && mkdir -p /data /work && chown app /data /work
COPY --from=build /out/transcoder /usr/local/bin/transcoder
USER app
ENV WORK_DIR=/work
EXPOSE 8090
ENTRYPOINT ["transcoder"]
