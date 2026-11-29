#!/bin/bash
set -eu -o pipefail

# A Railway TCP proxy targeting 3478 opts this single replica into hosted RTC.
# Explicit external SFU settings still use the normal Go startup/validation.
if [[ ${RAILWAY_TCP_APPLICATION_PORT:-} != 3478 || -n ${LIVEKIT_INTERNAL_URL:-}${LIVEKIT_API_KEY:-}${LIVEKIT_API_SECRET:-} ]]; then
  exec ./yueying
fi

domain=${RAILWAY_TCP_PROXY_DOMAIN:?missing Railway TCP proxy domain}
port=${RAILWAY_TCP_PROXY_PORT:?missing Railway TCP proxy port}
[[ $domain =~ ^[a-zA-Z0-9.-]+$ && $port =~ ^[1-9][0-9]{0,4}$ && $port -le 65535 ]]
node_ip=$(ip -4 -o addr show scope global | awk '$2 != "lo" && !found {split($4, a, "/"); print a[1]; found=1}')
[[ -n $node_ip ]] || { echo "Missing container IPv4 for the TURN relay" >&2; exit 1; }

umask 077
cfg=$(mktemp -d)
children=()
cleanup() {
  if (( ${#children[@]} )); then
    kill "${children[@]}" 2>/dev/null || true
    wait "${children[@]}" 2>/dev/null || true
  fi
  rm -f "$cfg/livekit.yaml" "$cfg/turn.conf" "$cfg/turn.pid" "$cfg/turn.db" "$cfg/turn.db-shm" "$cfg/turn.db-wal"
  rmdir "$cfg"
}
trap cleanup EXIT
trap 'exit 143' TERM INT

# All three processes share a lifetime. Restarting also rotates both secrets.
export LIVEKIT_INTERNAL_URL=http://127.0.0.1:7880 LIVEKIT_API_KEY=yueying
LIVEKIT_API_SECRET=$(openssl rand -hex 32)
export LIVEKIT_API_SECRET
turn_secret=$(openssl rand -hex 32)
cat >"$cfg/livekit.yaml" <<YAML
port: 7880
bind_addresses: ["127.0.0.1"]
rtc:
  node_ip: "$node_ip"
  use_external_ip: false
  udp_port: 7882
  tcp_port: 0
  turn_servers:
    - host: "$domain"
      port: $port
      protocol: tcp
      secret: "$turn_secret"
keys:
  yueying: "$LIVEKIT_API_SECRET"
YAML

cat >"$cfg/turn.conf" <<CONF
listening-port=3478
listening-ip=0.0.0.0
listening-ip=::
relay-ip=$node_ip
realm=yueying
fingerprint
use-auth-secret
static-auth-secret=$turn_secret
no-udp
no-tls
no-dtls
no-tcp-relay
no-cli
no-multicast-peers
denied-peer-ip=0.0.0.0-255.255.255.255
denied-peer-ip=::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
allowed-peer-ip=$node_ip
relay-threads=1
total-quota=256
userdb=$cfg/turn.db
pidfile=$cfg/turn.pid
simple-log
log-file=stdout
CONF

env -i PATH="$PATH" turnserver -c "$cfg/turn.conf" &
children+=($!)
env -i PATH="$PATH" livekit-server --config "$cfg/livekit.yaml" &
children+=($!)
for ((i=0; i<100; i++)); do
  kill -0 "${children[@]}" || { echo "Media service failed during startup" >&2; exit 1; }
  if (echo >/dev/tcp/127.0.0.1/7880) 2>/dev/null && (true >/dev/tcp/127.0.0.1/3478) 2>/dev/null; then
    ./yueying &
    children+=($!)
    wait -n || true
    echo "Room or media service exited" >&2
    exit 1
  fi
  sleep 0.2
done
echo "Timed out waiting for LiveKit and TURN" >&2
exit 1
