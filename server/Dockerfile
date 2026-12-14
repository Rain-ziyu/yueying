FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -o /yueying .

FROM livekit/livekit-server:v1.13.11 AS livekit

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates coturn iproute2 openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /yueying .
COPY --from=livekit /livekit-server /usr/local/bin/livekit-server
COPY --chmod=755 start-room.sh .
ENV NATIVE_CLIENT_ORIGINS=http://tauri.localhost,tauri://localhost,https://localhost,capacitor://localhost,https://yueying.localhost,resource://rawfile
USER nobody
CMD ["./start-room.sh"]
