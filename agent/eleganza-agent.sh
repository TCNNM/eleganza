#!/usr/bin/env bash
# Eleganza agent — reads local Linux metrics and pushes them to a Eleganza panel.
# No dependencies beyond bash, awk, df, uname and curl (or wget).
#
# Usage:
#   ELEGANZA_URL=https://status.example.com ELEGANZA_TOKEN=xxxx eleganza-agent --once
#   eleganza-agent                 # loop, reading /etc/eleganza-agent.env by default
#
# Environment:
#   ELEGANZA_URL             panel base URL (required)
#   ELEGANZA_TOKEN           agentKey from config.json (required)
#   ELEGANZA_INTERVAL        seconds between reports, default 20
#   ELEGANZA_NODE_NAME       hostname override
#   ELEGANZA_SERVICES        space separated units, e.g. "nginx xray"
#   ELEGANZA_MOUNTS          space separated mount points, default "/"
#   ELEGANZA_INSECURE        "1" to skip TLS verification (self-signed only)
#   ELEGANZA_AGENT_ENV       env file path, default /etc/eleganza-agent.env
#   ELEGANZA_ISP             three-network TCP latency targets, "key=host:port ..."
#                            keys: ct (电信) cu (联通) cm (移动); "off" to disable
#   ELEGANZA_ISP_SAMPLES     TCP connects per target per report, default 3
#   ELEGANZA_UPDATE_URL      agent script URL used by panel-triggered updates
#   ELEGANZA_NET_IFACE       network interface to monitor (auto-detected if empty)

set -uo pipefail

VERSION="1.4.0"
ENV_FILE="${ELEGANZA_AGENT_ENV:-/etc/eleganza-agent.env}"

load_env_file() {
  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in ''|'#'*) continue ;; esac
    case "$line" in *=*) ;; *) continue ;; esac
    key="${line%%=*}"
    value="${line#*=}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    case "$key" in ELEGANZA_*) ;; *) continue ;; esac
    case "$value" in
      \"*\") value="${value#\"}"; value="${value%\"}" ;;
      \'*\') value="${value#\'}"; value="${value%\'}" ;;
    esac
    export "$key=$value"
  done < "$ENV_FILE"
}

if [ -r "$ENV_FILE" ]; then
  load_env_file
fi

MODE="loop"
for arg in "$@"; do
  case "$arg" in
    --once) MODE="once" ;;
    --print) MODE="print" ;;
    -h|--help)
      sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

ELEGANZA_URL="${ELEGANZA_URL:-}"
ELEGANZA_TOKEN="${ELEGANZA_TOKEN:-}"
INTERVAL="${ELEGANZA_INTERVAL:-20}"
MOUNTS="${ELEGANZA_MOUNTS:-/}"
SERVICES="${ELEGANZA_SERVICES:-}"
INSECURE="${ELEGANZA_INSECURE:-0}"
AGENT_UPDATE_URL="${ELEGANZA_UPDATE_URL:-https://raw.githubusercontent.com/TCNNM/eleganza/refs/heads/main/agent/eleganza-agent.sh}"
UPDATE_REQUESTED=0
PROXY_SYNC_REQUESTED=0
SELF_PATH="${BASH_SOURCE[0]:-$0}"
case "$SELF_PATH" in
  /*) ;;
  *) SELF_PATH="$(cd "$(dirname "$SELF_PATH")" 2>/dev/null && pwd)/$(basename "$SELF_PATH")" ;;
esac
SELF_PATH="$(readlink -f "$SELF_PATH" 2>/dev/null || printf '%s' "$SELF_PATH")"
ISP_TARGETS="${ELEGANZA_ISP:-off}"
ISP_SAMPLES="${ELEGANZA_ISP_SAMPLES:-3}"
case "$ISP_SAMPLES" in ''|*[!0-9]*) ISP_SAMPLES=3 ;; esac
[ "$ISP_SAMPLES" -lt 1 ] && ISP_SAMPLES=1
[ "$ISP_SAMPLES" -gt 10 ] && ISP_SAMPLES=10

case "$INTERVAL" in
  ''|*[!0-9]*) INTERVAL=20 ;;
esac
[ "$INTERVAL" -lt 5 ] && INTERVAL=5

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >&2
}

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/ }"
  s="${s//$'\r'/ }"
  s="${s//$'\t'/ }"
  printf '%s' "$s"
}

http_get() {
  local url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 6 "$url" 2>/dev/null
    return
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -qO- --timeout=6 "$url" 2>/dev/null
    return
  fi
}

PUBLIC_IP=""
GEO_CITY=""
GEO_REGION=""
GEO_COUNTRY=""
GEO_LAT=""
GEO_LON=""
GEO_AT=0

collect_public_identity() {
  local now geo loc
  now="$(date +%s)"
  if [ "$GEO_AT" -gt 0 ] && [ $((now - GEO_AT)) -lt 21600 ]; then
    return
  fi
  GEO_AT="$now"

  PUBLIC_IP="$(http_get https://api.ipify.org | tr -d '\r\n' | head -c 64)"
  if [ -z "$PUBLIC_IP" ]; then
    PUBLIC_IP="$(http_get https://api64.ipify.org | tr -d '\r\n' | head -c 64)"
  fi
  if [ -z "$PUBLIC_IP" ]; then
    GEO_AT=$((now - 21600 + 600))
    return
  fi

  geo="$(http_get "https://ipinfo.io/${PUBLIC_IP}/json")"
  [ -n "$geo" ] || return
  GEO_CITY="$(printf '%s' "$geo" | sed -n 's/.*"city"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  GEO_REGION="$(printf '%s' "$geo" | sed -n 's/.*"region"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  GEO_COUNTRY="$(printf '%s' "$geo" | sed -n 's/.*"country"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  loc="$(printf '%s' "$geo" | sed -n 's/.*"loc"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  if [ -n "$loc" ]; then
    GEO_LAT="${loc%%,*}"
    GEO_LON="${loc#*,}"
    case "$GEO_LAT" in ''|*[!0-9.-]*) GEO_LAT="" ;; esac
    case "$GEO_LON" in ''|*[!0-9.-]*) GEO_LON="" ;; esac
  fi
}

read_cpu_snapshot() {
  awk '/^cpu /{print $2, $3, $4, $5, $6, $7, $8}' /proc/stat 2>/dev/null
}

collect_cpu() {
  local first second usage
  first="$(read_cpu_snapshot)"
  sleep 1
  second="$(read_cpu_snapshot)"
  usage="$(awk -v a="$first" -v b="$second" 'BEGIN {
    n = split(a, x, " ");
    if (n < 4 || split(b, y, " ") < 4) { print "0"; exit }
    total = 0; idle = 0;
    for (i = 1; i <= n; i++) { delta = y[i] - x[i]; if (delta < 0) delta = 0; total += delta; if (i == 4 || i == 5) idle += delta }
    if (total <= 0) { print "0"; exit }
    printf "%.1f", (total - idle) * 100 / total
  }')"
  printf '%s' "${usage:-0}"
}

collect_disks() {
  local mount line total_kb used_kb cap percent output sep
  output=""
  sep=""
  for mount in $MOUNTS; do
    [ -d "$mount" ] || continue
    line="$(df -P -k "$mount" 2>/dev/null | awk 'NR==2 {print $2"\t"$3"\t"$5"\t"$6}')"
    [ -n "$line" ] || continue
    IFS=$'\t' read -r total_kb used_kb cap mount_point <<< "$line"
    percent="${cap%\%}"
    case "$percent" in ''|*[!0-9]*) percent=0 ;; esac
    output="${output}${sep}{\"mount\":\"$(json_escape "$mount_point")\",\"total\":$((total_kb * 1024)),\"used\":$((used_kb * 1024)),\"percent\":$percent}"
    sep=","
  done
  printf '%s' "$output"
}

collect_services() {
  local service status output sep
  output=""
  sep=""
  [ -n "$SERVICES" ] || { printf '%s' ""; return; }
  for service in $SERVICES; do
    status="false"
    if command -v systemctl >/dev/null 2>&1; then
      [ "$(systemctl is-active "$service" 2>/dev/null || true)" = "active" ] && status="true"
    elif command -v rc-service >/dev/null 2>&1; then
      rc-service "$service" status >/dev/null 2>&1 && status="true"
    elif command -v service >/dev/null 2>&1; then
      service "$service" status >/dev/null 2>&1 && status="true"
    fi
    output="${output}${sep}{\"name\":\"$(json_escape "$service")\",\"active\":$status}"
    sep=","
  done
  printf '%s' "$output"
}

# Prints one TCP connect time in ms, or nothing on failure.
tcp_connect_ms() {
  local host="$1" port="$2" seconds start end
  if command -v curl >/dev/null 2>&1; then
    seconds="$(curl -so /dev/null --connect-timeout 2 --max-time 3 \
      -w '%{time_connect} %{time_namelookup}' "http://${host}:${port}/" 2>/dev/null)"
    connect="${seconds%% *}"
    lookup="${seconds#* }"
    [ "$lookup" = "$seconds" ] && lookup=0
    awk -v s="$connect" -v n="$lookup" 'BEGIN {
      v = s - n
      if (v < 0) v = s
      if (v + 0 > 0) printf "%.1f", v * 1000
    }'
    return
  fi
  start="$(date +%s%N 2>/dev/null)"
  case "$start" in *N|'') return ;; esac
  if timeout 2 bash -c "exec 3<>/dev/tcp/${host}/${port}" 2>/dev/null; then
    end="$(date +%s%N)"
    awk -v a="$start" -v b="$end" 'BEGIN { printf "%.1f", (b - a) / 1000000 }'
  fi
}

# Measures one ISP target: prints {"key":..,"ms":..,"loss":..}
measure_isp() {
  local key="$1" host="$2" port="$3" i value sum=0 ok=0 best=""
  for i in $(seq 1 "$ISP_SAMPLES"); do
    value="$(tcp_connect_ms "$host" "$port")"
    if [ -n "$value" ]; then
      ok=$((ok + 1))
      sum="$(awk -v a="$sum" -v b="$value" 'BEGIN { printf "%.1f", a + b }')"
    fi
  done
  if [ "$ok" -gt 0 ]; then
    best="$(awk -v s="$sum" -v n="$ok" 'BEGIN { printf "%.1f", s / n }')"
  fi
  printf '{"key":"%s","ms":%s,"loss":%s}' "$key" "${best:-null}" \
    "$(awk -v ok="$ok" -v n="$ISP_SAMPLES" 'BEGIN { printf "%.0f", (n - ok) * 100 / n }')"
}

collect_isp() {
  local entry key addr host port tmp output sep file
  case "$ISP_TARGETS" in ''|off|OFF|0|none) return ;; esac
  tmp="$(mktemp -d 2>/dev/null || echo "/tmp/eleganza-isp.$$")"
  mkdir -p "$tmp"
  for entry in $ISP_TARGETS; do
    key="${entry%%=*}"
    addr="${entry#*=}"
    case "$key" in ct|cu|cm) ;; *) continue ;; esac
    host="${addr%:*}"
    port="${addr##*:}"
    [ "$host" = "$addr" ] && port=80
    case "$port" in ''|*[!0-9]*) port=80 ;; esac
    measure_isp "$key" "$host" "$port" > "$tmp/$key" &
  done
  wait
  output=""
  sep=""
  for file in "$tmp"/ct "$tmp"/cu "$tmp"/cm; do
    [ -s "$file" ] || continue
    output="${output}${sep}$(cat "$file")"
    sep=","
  done
  rm -rf "$tmp"
  printf '%s' "$output"
}

read_nic_bytes() {
  local iface="$1" rx_file tx_file rx=0 tx=0
  if [ -n "$iface" ] && [ -r "/sys/class/net/$iface/statistics/rx_bytes" ]; then
    rx_file="/sys/class/net/$iface/statistics/rx_bytes"
    tx_file="/sys/class/net/$iface/statistics/tx_bytes"
    read -r rx < "$rx_file" 2>/dev/null || rx=0
    read -r tx < "$tx_file" 2>/dev/null || tx=0
    case "$rx" in ''|*[!0-9]*) rx=0 ;; esac
    case "$tx" in ''|*[!0-9]*) tx=0 ;; esac
    printf '%s %s' "$rx" "$tx"
    return
  fi
  awk 'NR>2 { gsub(/:/, " "); if ($1 != "lo" && $1 != "") { rx += $2; tx += $10 } } END { printf "%.0f %.0f", rx+0, tx+0 }' /proc/net/dev 2>/dev/null || printf '0 0'
}

detect_nic() {
  local wanted="${ELEGANZA_NET_IFACE:-}" def="" d name rx tx sum best="" best_bytes=-1
  if [ -n "$wanted" ] && [ -r "/sys/class/net/$wanted/statistics/rx_bytes" ]; then
    printf '%s' "$wanted"
    return
  fi
  if command -v ip >/dev/null 2>&1; then
    def="$(ip -o route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev") {print $(i+1); exit}}')"
  fi
  if [ -z "$def" ] && [ -r /proc/net/route ]; then
    def="$(awk '$2=="00000000" {print $1; exit}' /proc/net/route 2>/dev/null)"
  fi
  if [ -n "$def" ] && [ -r "/sys/class/net/$def/statistics/rx_bytes" ]; then
    printf '%s' "$def"
    return
  fi
  for d in /sys/class/net/*; do
    [ -d "$d/statistics" ] || continue
    name="${d##*/}"
    case "$name" in lo|docker*|veth*|br-*|virbr*|sit*|tun*|tap*|dummy*) continue ;; esac
    set -- $(read_nic_bytes "$name")
    rx="${1:-0}"; tx="${2:-0}"
    sum=$((rx + tx))
    if [ "$sum" -gt "$best_bytes" ]; then
      best="$name"
      best_bytes="$sum"
    fi
  done
  printf '%s' "$best"
}

build_payload() {
  local host platform kernel uptime load cores cpu_model cpu_usage
  local load1 load5 load15 mem_total_kb mem_avail_kb mem_used disks services
  local nic rx1 tx1 rx2 tx2 t1 t2 dt rx_rate tx_rate
  local public_ip location_json payload isp

  nic="$(detect_nic)"
  t1="$(date +%s 2>/dev/null || echo 0)"
  set -- $(read_nic_bytes "$nic")
  rx1="${1:-0}"; tx1="${2:-0}"

  host="${ELEGANZA_NODE_NAME:-$(hostname 2>/dev/null || echo unknown)}"
  kernel="$(uname -r 2>/dev/null || echo unknown)"
  if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    platform="$(. /etc/os-release 2>/dev/null; printf '%s' "${PRETTY_NAME:-${NAME:-Linux}}")"
  else
    platform="$(uname -s 2>/dev/null || echo unknown)"
  fi

  uptime=0
  if [ -r /proc/uptime ]; then
    read -r uptime _ < /proc/uptime
    uptime="${uptime%.*}"
  fi
  case "$uptime" in ''|*[!0-9]*) uptime=0 ;; esac

  load="$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo "0.00 0.00 0.00")"
  set -- $load
  load1="${1:-0.00}"; load5="${2:-0.00}"; load15="${3:-0.00}"

  cores="$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)"
  cpu_model="$(awk -F': ' '/model name|Hardware|Processor/{print $2; exit}' /proc/cpuinfo 2>/dev/null | sed 's/^[[:space:]]*//')"
  [ -n "$cpu_model" ] || cpu_model="unknown"
  cpu_usage="$(collect_cpu)"

  mem_total_kb="$(awk '/^MemTotal:/{print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  mem_avail_kb="$(awk '/^MemAvailable:/{print $2}' /proc/meminfo 2>/dev/null || awk '/^MemFree:/{print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  case "$mem_total_kb" in ''|*[!0-9]*) mem_total_kb=0 ;; esac
  case "$mem_avail_kb" in ''|*[!0-9]*) mem_avail_kb=0 ;; esac
  [ "$mem_avail_kb" -gt "$mem_total_kb" ] && mem_avail_kb=0
  mem_used=$(( (mem_total_kb - mem_avail_kb) * 1024 ))

  disks="$(collect_disks)"
  services="$(collect_services)"
  isp="$(collect_isp)"
  collect_public_identity
  public_ip="$PUBLIC_IP"
  location_json="{\"city\":\"$(json_escape "$GEO_CITY")\",\"region\":\"$(json_escape "$GEO_REGION")\",\"country\":\"$(json_escape "$GEO_COUNTRY")\",\"lat\":${GEO_LAT:-null},\"lon\":${GEO_LON:-null}}"

collect_nic_cycle() {
  local nic="$1" cur_rx="$2" cur_tx="$3"
  local today_rx=0 today_tx=0 month_rx=0 month_tx=0 src="nic"
  local vjson="" parsed=""

  # Priority 1: read server's own vnStat NIC database (respects server's MonthRotate billing cycle)
  if [ -n "$nic" ] && command -v vnstat >/dev/null 2>&1; then
    vjson="$(vnstat -i "$nic" --json 2>/dev/null || true)"
    if [ -n "$vjson" ] && command -v jq >/dev/null 2>&1; then
      parsed="$(printf '%s' "$vjson" | jq -r '
        (.interfaces[0].traffic // {}) as $t |
        (($t.day // []) | last // {}) as $d |
        (($t.month // []) | last // {}) as $m |
        [($d.rx // 0), ($d.tx // 0), ($m.rx // 0), ($m.tx // 0)] | @tsv
      ' 2>/dev/null || true)"
    elif [ -n "$vjson" ] && command -v python3 >/dev/null 2>&1; then
      parsed="$(printf '%s' "$vjson" | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
    t = data["interfaces"][0]["traffic"]
    d = t.get("day", [{}])[-1] if t.get("day") else {}
    m = t.get("month", [{}])[-1] if t.get("month") else {}
    print(int(d.get("rx", 0)), int(d.get("tx", 0)), int(m.get("rx", 0)), int(m.get("tx", 0)))
except Exception:
    pass
' 2>/dev/null || true)"
    fi
    if [ -n "$parsed" ]; then
      set -- $parsed
      if [ "${3:-0}" -gt 0 ] || [ "${4:-0}" -gt 0 ] || [ "${1:-0}" -gt 0 ] || [ "${2:-0}" -gt 0 ]; then
        printf '%s %s %s %s %s' "${1:-0}" "${2:-0}" "${3:-0}" "${4:-0}" "vnstat"
        return
      fi
    fi
  fi

  # Priority 2: local NIC state file tracking server's daily & monthly cycle across reboots
  local state_dir="/var/lib/eleganza-agent"
  local state_file="$state_dir/nic-traffic.state"
  if ! mkdir -p "$state_dir" 2>/dev/null || [ ! -w "$state_dir" ]; then
    state_file="${TMPDIR:-/tmp}/eleganza-nic-traffic.state"
  fi
  local day_key month_key
  day_key="$(date +%Y-%m-%d 2>/dev/null || echo 1970-01-01)"
  month_key="$(date +%Y-%m 2>/dev/null || echo 1970-01)"

  local s_nic="" s_rx=0 s_tx=0 s_day="" s_drx=0 s_dtx=0 s_mon="" s_mrx=0 s_mtx=0
  if [ -r "$state_file" ]; then
    read -r s_nic s_rx s_tx s_day s_drx s_dtx s_mon s_mrx s_mtx < "$state_file" 2>/dev/null || true
  fi

  local drx=0 dtx=0
  if [ "$s_nic" = "$nic" ] && [ -n "$s_day" ]; then
    if [ "$cur_rx" -ge "${s_rx:-0}" ]; then drx=$((cur_rx - s_rx)); else drx="$cur_rx"; fi
    if [ "$cur_tx" -ge "${s_tx:-0}" ]; then dtx=$((cur_tx - s_tx)); else dtx="$cur_tx"; fi
    if [ "$s_day" = "$day_key" ]; then
      today_rx=$(( ${s_drx:-0} + drx ))
      today_tx=$(( ${s_dtx:-0} + dtx ))
    else
      today_rx="$drx"
      today_tx="$dtx"
    fi
    if [ "$s_mon" = "$month_key" ]; then
      month_rx=$(( ${s_mrx:-0} + drx ))
      month_tx=$(( ${s_mtx:-0} + dtx ))
    else
      month_rx="$drx"
      month_tx="$dtx"
    fi
  fi

  printf '%s %s %s %s %s %s %s %s %s\n' \
    "${nic:-auto}" "$cur_rx" "$cur_tx" "$day_key" "$today_rx" "$today_tx" "$month_key" "$month_rx" "$month_tx" \
    > "${state_file}.tmp" 2>/dev/null && mv -f "${state_file}.tmp" "$state_file" 2>/dev/null || true

  printf '%s %s %s %s %s' "$today_rx" "$today_tx" "$month_rx" "$month_tx" "$src"
}

  t2="$(date +%s 2>/dev/null || echo "$t1")"
  dt=$((t2 - t1))
  if [ "$dt" -lt 1 ]; then
    sleep 1
    dt=1
  fi
  set -- $(read_nic_bytes "$nic")
  rx2="${1:-0}"; tx2="${2:-0}"
  rx_rate=0
  tx_rate=0
  if [ "$rx2" -ge "$rx1" ]; then rx_rate=$(( (rx2 - rx1) / dt )); fi
  if [ "$tx2" -ge "$tx1" ]; then tx_rate=$(( (tx2 - tx1) / dt )); fi

detect_nic_reset_info() {
  local nic="$1" day="" vjson=""
  if [ -n "${ELEGANZA_TRAFFIC_RESET_DAY:-}" ]; then
    case "$ELEGANZA_TRAFFIC_RESET_DAY" in
      ''|*[!0-9]*) ;;
      *)
        if [ "$ELEGANZA_TRAFFIC_RESET_DAY" -ge 1 ] && [ "$ELEGANZA_TRAFFIC_RESET_DAY" -le 31 ]; then
          day="$ELEGANZA_TRAFFIC_RESET_DAY"
        fi
        ;;
    esac
  fi
  if [ -z "$day" ] && [ -r /etc/vnstat.conf ]; then
    day="$(awk '/^[[:space:]]*MonthRotate[[:space:]]+[0-9]+/ { print $2; exit }' /etc/vnstat.conf 2>/dev/null || true)"
    case "$day" in
      ''|*[!0-9]*) day="" ;;
      *) [ "$day" -ge 1 ] && [ "$day" -le 31 ] || day="" ;;
    esac
  fi
  if [ -z "$day" ] && [ -n "$nic" ] && command -v vnstat >/dev/null 2>&1; then
    vjson="$(vnstat -i "$nic" --json 2>/dev/null || true)"
    if [ -n "$vjson" ] && command -v jq >/dev/null 2>&1; then
      day="$(printf '%s' "$vjson" | jq -r '.interfaces[0].created.date.day // empty' 2>/dev/null || true)"
    fi
    case "$day" in
      ''|*[!0-9]*) day="" ;;
      *) [ "$day" -ge 1 ] && [ "$day" -le 31 ] || day="" ;;
    esac
  fi
  [ -n "$day" ] || day=1

  local next_ms=""
  if command -v python3 >/dev/null 2>&1; then
    next_ms="$(python3 - "$day" <<'PY' 2>/dev/null || true
import calendar, datetime, sys
day = int(sys.argv[1])
now = datetime.datetime.now().astimezone()
def make_dt(y, m, d):
    last = calendar.monthrange(y, m)[1]
    return now.replace(year=y, month=m, day=min(d, last), hour=0, minute=0, second=0, microsecond=0)
nxt = make_dt(now.year, now.month, day)
if nxt <= now:
    y, m = (now.year + 1, 1) if now.month == 12 else (now.year, now.month + 1)
    nxt = make_dt(y, m, day)
print(int(nxt.timestamp() * 1000))
PY
)"
  fi
  case "$next_ms" in ''|*[!0-9]*) next_ms="null" ;; esac
  printf '%s %s' "$day" "$next_ms"
}

  local cyc_today_rx=0 cyc_today_tx=0 cyc_month_rx=0 cyc_month_tx=0 cyc_src="nic"
  set -- $(collect_nic_cycle "$nic" "$rx2" "$tx2")
  cyc_today_rx="${1:-0}"; cyc_today_tx="${2:-0}"; cyc_month_rx="${3:-0}"; cyc_month_tx="${4:-0}"; cyc_src="${5:-nic}"

  local nic_reset_day=1 nic_next_reset="null"
  set -- $(detect_nic_reset_info "$nic")
  nic_reset_day="${1:-1}"; nic_next_reset="${2:-null}"

  local proxy_rev="" proxy_xray="false" proxy_hy2="false"
  [ -r /var/lib/eleganza-agent/proxy.rev ] && proxy_rev="$(tr -d '\r\n' < /var/lib/eleganza-agent/proxy.rev 2>/dev/null || true)"
  if command -v systemctl >/dev/null 2>&1; then
    [ "$(systemctl is-active eleganza-xray.service 2>/dev/null || true)" = "active" ] && proxy_xray="true"
    if systemctl list-units --type=service --state=active 'eleganza-hy2-*.service' --no-legend 2>/dev/null | grep -q 'eleganza-hy2-'; then
      proxy_hy2="true"
    fi
  fi

  payload="$(cat <<EOF
{"hostname":"$(json_escape "$host")","platform":"$(json_escape "$platform")","kernel":"$(json_escape "$kernel")","agentVersion":"$VERSION","publicIp":"$(json_escape "$public_ip")","location":$location_json,"uptimeSeconds":$uptime,"cpu":{"usage":$cpu_usage,"cores":$cores,"model":"$(json_escape "$cpu_model")"},"memory":{"total":$((mem_total_kb * 1024)),"used":$mem_used},"disks":[$disks],"net":{"iface":"$(json_escape "$nic")","source":"$(json_escape "$cyc_src")","rxBytes":$rx2,"txBytes":$tx2,"rxRate":$rx_rate,"txRate":$tx_rate,"todayRx":$cyc_today_rx,"todayTx":$cyc_today_tx,"monthRx":$cyc_month_rx,"monthTx":$cyc_month_tx,"resetDay":$nic_reset_day,"nextResetAt":$nic_next_reset},"load":[$load1,$load5,$load15],"services":[$services],"isp":[$isp],"proxy":{"revision":"$(json_escape "$proxy_rev")","xrayActive":$proxy_xray,"hysteria2Active":$proxy_hy2}}
EOF
)"
  printf '%s' "$payload"
}

post_report() {
  local payload="$1" output status
  UPDATE_REQUESTED=0
  PROXY_SYNC_REQUESTED=0
  if command -v curl >/dev/null 2>&1; then
    if [ "$INSECURE" = "1" ]; then
      output="$(curl -fsS -k --max-time 20 -X POST "${ELEGANZA_URL%/}/api/agent/report" \
        -H "Authorization: Bearer ${ELEGANZA_TOKEN}" \
        -H "Content-Type: application/json" \
        --data-binary "$payload" 2>&1)"
      status=$?
    else
      output="$(curl -fsS --max-time 20 -X POST "${ELEGANZA_URL%/}/api/agent/report" \
        -H "Authorization: Bearer ${ELEGANZA_TOKEN}" \
        -H "Content-Type: application/json" \
        --data-binary "$payload" 2>&1)"
      status=$?
    fi
    if [ "$status" -ne 0 ]; then
      printf '%s\n' "$output" >&2
      return 1
    fi
    case "$output" in *'"update":true'*) UPDATE_REQUESTED=1 ;; esac
    case "$output" in *'"proxySync":true'*) PROXY_SYNC_REQUESTED=1 ;; esac
    return 0
  fi
  if command -v wget >/dev/null 2>&1; then
    output="$(wget -q -O - --timeout=20 --header="Authorization: Bearer ${ELEGANZA_TOKEN}" \
      --header="Content-Type: application/json" --post-data="$payload" \
      "${ELEGANZA_URL%/}/api/agent/report" 2>&1)"
    status=$?
    if [ "$status" -ne 0 ]; then
      printf '%s\n' "$output" >&2
      return 1
    fi
    case "$output" in *'"update":true'*) UPDATE_REQUESTED=1 ;; esac
    case "$output" in *'"proxySync":true'*) PROXY_SYNC_REQUESTED=1 ;; esac
    return 0
  fi
  echo "需要 curl 或 wget" >&2
  return 2
}

download_file() {
  local url="$1" output="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --max-time 60 "$url" -o "$output"
    return
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -qO "$output" --timeout=60 --tries=2 "$url"
    return
  fi
  return 1
}

post_proxy_status() {
  local rev="$1" st="$2" msg="$3" xray_act="$4" hy2_act="$5" body
  body="{\"revision\":\"$(json_escape "$rev")\",\"status\":\"$(json_escape "$st")\",\"message\":\"$(json_escape "$msg")\",\"xrayActive\":$xray_act,\"hysteria2Active\":$hy2_act}"
  if command -v curl >/dev/null 2>&1; then
    if [ "$INSECURE" = "1" ]; then
      curl -fsS -k --max-time 15 -X POST "${ELEGANZA_URL%/}/api/agent/proxy-status" \
        -H "Authorization: Bearer ${ELEGANZA_TOKEN}" \
        -H "Content-Type: application/json" \
        --data-binary "$body" >/dev/null 2>&1 || true
    else
      curl -fsS --max-time 15 -X POST "${ELEGANZA_URL%/}/api/agent/proxy-status" \
        -H "Authorization: Bearer ${ELEGANZA_TOKEN}" \
        -H "Content-Type: application/json" \
        --data-binary "$body" >/dev/null 2>&1 || true
    fi
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O /dev/null --timeout=15 --header="Authorization: Bearer ${ELEGANZA_TOKEN}" \
      --header="Content-Type: application/json" --post-data="$body" \
      "${ELEGANZA_URL%/}/api/agent/proxy-status" >/dev/null 2>&1 || true
  fi
}

detect_arch() {
  case "$(uname -m)" in
    x86_64|amd64) printf 'amd64' ;;
    aarch64|arm64) printf 'arm64' ;;
    armv7l|armv7) printf 'armv7' ;;
    i386|i686) printf '386' ;;
    *) printf 'amd64' ;;
  esac
}

ensure_xray_installed() {
  if [ -x /usr/local/bin/xray ]; then return 0; fi
  local arch zip_name url tmp_dir
  arch="$(detect_arch)"
  case "$arch" in
    amd64) zip_name="Xray-linux-64.zip" ;;
    arm64) zip_name="Xray-linux-arm64-v8a.zip" ;;
    armv7) zip_name="Xray-linux-arm32-v7a.zip" ;;
    386) zip_name="Xray-linux-32.zip" ;;
  esac
  url="https://github.com/XTLS/Xray-core/releases/latest/download/${zip_name}"
  tmp_dir="$(mktemp -d 2>/dev/null || echo "/tmp/eleganza-xray.$$")"
  mkdir -p "$tmp_dir"
  log "正在安装 Xray-core (${zip_name})..."
  if ! download_file "$url" "$tmp_dir/xray.zip"; then
    rm -rf "$tmp_dir"
    return 1
  fi
  if command -v unzip >/dev/null 2>&1; then
    unzip -qo "$tmp_dir/xray.zip" -d "$tmp_dir" || { rm -rf "$tmp_dir"; return 1; }
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$tmp_dir/xray.zip" "$tmp_dir" || { rm -rf "$tmp_dir"; return 1; }
  else
    rm -rf "$tmp_dir"
    return 1
  fi
  mkdir -p /usr/local/bin /usr/local/share/xray
  install -m 0755 "$tmp_dir/xray" /usr/local/bin/xray
  [ -f "$tmp_dir/geoip.dat" ] && install -m 0644 "$tmp_dir/geoip.dat" /usr/local/share/xray/geoip.dat
  [ -f "$tmp_dir/geosite.dat" ] && install -m 0644 "$tmp_dir/geosite.dat" /usr/local/share/xray/geosite.dat
  rm -rf "$tmp_dir"
  return 0
}

ensure_hysteria_installed() {
  if [ -x /usr/local/bin/hysteria ]; then return 0; fi
  local arch bin_name url tmp_bin
  arch="$(detect_arch)"
  case "$arch" in
    amd64) bin_name="hysteria-linux-amd64" ;;
    arm64) bin_name="hysteria-linux-arm64" ;;
    armv7) bin_name="hysteria-linux-arm" ;;
    386) bin_name="hysteria-linux-386" ;;
  esac
  url="https://github.com/apernet/hysteria/releases/latest/download/${bin_name}"
  tmp_bin="$(mktemp /tmp/eleganza-hy2.XXXXXX 2>/dev/null || echo "/tmp/eleganza-hy2.$$")"
  log "正在安装 Hysteria2 (${bin_name})..."
  if ! download_file "$url" "$tmp_bin"; then
    rm -f "$tmp_bin"
    return 1
  fi
  mkdir -p /usr/local/bin
  install -m 0755 "$tmp_bin" /usr/local/bin/hysteria
  rm -f "$tmp_bin"
  return 0
}

ensure_self_signed_cert() {
  mkdir -p /etc/eleganza/certs
  if [ -s /etc/eleganza/certs/selfsigned.crt ] && [ -s /etc/eleganza/certs/selfsigned.key ]; then
    return 0
  fi
  if ! command -v openssl >/dev/null 2>&1; then
    return 1
  fi
  openssl ecparam -genkey -name prime256v1 -out /etc/eleganza/certs/selfsigned.key >/dev/null 2>&1 || return 1
  openssl req -new -x509 -days 3650 -key /etc/eleganza/certs/selfsigned.key \
    -out /etc/eleganza/certs/selfsigned.crt -subj "/CN=bing.com" >/dev/null 2>&1 || return 1
  chmod 0600 /etc/eleganza/certs/selfsigned.key
  chmod 0644 /etc/eleganza/certs/selfsigned.crt
  return 0
}

sync_proxies() {
  local manifest_file rev needs_cert xray_en xray_b64 hy2_count
  manifest_file="$(mktemp /tmp/eleganza-manifest.XXXXXX 2>/dev/null || echo "/tmp/eleganza-manifest.$$")"
  if command -v curl >/dev/null 2>&1; then
    if [ "$INSECURE" = "1" ]; then
      curl -fsS -k --max-time 25 -H "Authorization: Bearer ${ELEGANZA_TOKEN}" \
        "${ELEGANZA_URL%/}/api/agent/proxy-bundle" -o "$manifest_file" 2>/dev/null || { rm -f "$manifest_file"; return 1; }
    else
      curl -fsS --max-time 25 -H "Authorization: Bearer ${ELEGANZA_TOKEN}" \
        "${ELEGANZA_URL%/}/api/agent/proxy-bundle" -o "$manifest_file" 2>/dev/null || { rm -f "$manifest_file"; return 1; }
    fi
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$manifest_file" --timeout=25 --header="Authorization: Bearer ${ELEGANZA_TOKEN}" \
      "${ELEGANZA_URL%/}/api/agent/proxy-bundle" 2>/dev/null || { rm -f "$manifest_file"; return 1; }
  else
    rm -f "$manifest_file"
    return 1
  fi

  rev="$(sed -n 's/^REVISION=//p' "$manifest_file" | head -n 1 | tr -d '\r')"
  needs_cert="$(sed -n 's/^NEEDS_SELF_SIGNED=//p' "$manifest_file" | head -n 1 | tr -d '\r')"
  xray_en="$(sed -n 's/^XRAY_ENABLED=//p' "$manifest_file" | head -n 1 | tr -d '\r')"
  xray_b64="$(sed -n 's/^XRAY_CONFIG_B64=//p' "$manifest_file" | head -n 1 | tr -d '\r')"
  hy2_count="$(sed -n 's/^HY2_COUNT=//p' "$manifest_file" | head -n 1 | tr -d '\r')"
  case "$hy2_count" in ''|*[!0-9]*) hy2_count=0 ;; esac

  mkdir -p /etc/eleganza /var/lib/eleganza-agent

  if [ "$needs_cert" = "1" ]; then
    if ! ensure_self_signed_cert; then
      rm -f "$manifest_file"
      post_proxy_status "$rev" "error" "生成自签名证书失败（请确保已安装 openssl）" "false" "false"
      return 1
    fi
  fi

  local xray_active="false" hy2_active="false"

  # 1. Xray (VLESS)
  if [ "$xray_en" = "1" ] && [ -n "$xray_b64" ]; then
    if ! ensure_xray_installed; then
      rm -f "$manifest_file"
      post_proxy_status "$rev" "error" "自动安装 Xray-core 失败（请检查网络与 unzip/python3）" "false" "false"
      return 1
    fi
    printf '%s' "$xray_b64" | base64 -d > /etc/eleganza/xray.json
    cat > /etc/systemd/system/eleganza-xray.service <<'UNIT'
[Unit]
Description=Eleganza Managed Xray Service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/xray run -c /etc/eleganza/xray.json
Restart=on-failure
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload >/dev/null 2>&1 || true
    systemctl enable eleganza-xray.service >/dev/null 2>&1 || true
    if ! systemctl restart eleganza-xray.service >/dev/null 2>&1; then
      rm -f "$manifest_file"
      post_proxy_status "$rev" "error" "Xray 启动失败，请检查端口占用或 journalctl -u eleganza-xray" "false" "false"
      return 1
    fi
    sleep 1
    [ "$(systemctl is-active eleganza-xray.service 2>/dev/null || true)" = "active" ] && xray_active="true"
  else
    if systemctl list-unit-files eleganza-xray.service >/dev/null 2>&1; then
      systemctl disable --now eleganza-xray.service >/dev/null 2>&1 || true
      rm -f /etc/systemd/system/eleganza-xray.service /etc/eleganza/xray.json
      systemctl daemon-reload >/dev/null 2>&1 || true
    fi
  fi

  # 2. Hysteria2
  local active_hy2_ids=" " i id port hop cfg_b64 unit_file
  if [ "$hy2_count" -gt 0 ]; then
    if ! ensure_hysteria_installed; then
      rm -f "$manifest_file"
      post_proxy_status "$rev" "error" "自动安装 Hysteria2 失败（请检查网络）" "$xray_active" "false"
      return 1
    fi
    i=0
    while [ "$i" -lt "$hy2_count" ]; do
      id="$(sed -n "s/^HY2_${i}_ID=//p" "$manifest_file" | head -n 1 | tr -d '\r')"
      port="$(sed -n "s/^HY2_${i}_PORT=//p" "$manifest_file" | head -n 1 | tr -d '\r')"
      hop="$(sed -n "s/^HY2_${i}_HOP=//p" "$manifest_file" | head -n 1 | tr -d '\r')"
      cfg_b64="$(sed -n "s/^HY2_${i}_CONFIG_B64=//p" "$manifest_file" | head -n 1 | tr -d '\r')"
      if [ -n "$id" ] && [ -n "$cfg_b64" ]; then
        active_hy2_ids="${active_hy2_ids}${id} "
        printf '%s' "$cfg_b64" | base64 -d > "/etc/eleganza/hysteria2-${id}.yaml"
        unit_file="/etc/systemd/system/eleganza-hy2-${id}.service"
        cat > "$unit_file" <<UNIT
[Unit]
Description=Eleganza Managed Hysteria2 (${id})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/hysteria server -c /etc/eleganza/hysteria2-${id}.yaml
Restart=on-failure
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
UNIT
        if [ -n "$hop" ] && [ -n "$port" ] && command -v iptables >/dev/null 2>&1; then
          local hop_colon="${hop//-/:}"
          iptables -t nat -C PREROUTING -p udp --dport "$hop_colon" -j REDIRECT --to-ports "$port" 2>/dev/null \
            || iptables -t nat -A PREROUTING -p udp --dport "$hop_colon" -j REDIRECT --to-ports "$port" 2>/dev/null || true
        fi
        systemctl daemon-reload >/dev/null 2>&1 || true
        systemctl enable "eleganza-hy2-${id}.service" >/dev/null 2>&1 || true
        if ! systemctl restart "eleganza-hy2-${id}.service" >/dev/null 2>&1; then
          rm -f "$manifest_file"
          post_proxy_status "$rev" "error" "Hysteria2 (${id}) 启动失败，请检查 journalctl -u eleganza-hy2-${id}" "$xray_active" "false"
          return 1
        fi
      fi
      i=$((i + 1))
    done
    sleep 1
    if systemctl list-units --type=service --state=active 'eleganza-hy2-*.service' --no-legend 2>/dev/null | grep -q 'eleganza-hy2-'; then
      hy2_active="true"
    fi
  fi

  # Remove stale Hysteria2 units
  for unit_file in /etc/systemd/system/eleganza-hy2-*.service; do
    [ -e "$unit_file" ] || continue
    local base_name="${unit_file##*/}"
    local uid="${base_name#eleganza-hy2-}"
    uid="${uid%.service}"
    case "$active_hy2_ids" in
      *" ${uid} "*) ;;
      *)
        systemctl disable --now "$base_name" >/dev/null 2>&1 || true
        rm -f "$unit_file" "/etc/eleganza/hysteria2-${uid}.yaml"
        systemctl daemon-reload >/dev/null 2>&1 || true
        ;;
    esac
  done

  printf '%s\n' "$rev" > /var/lib/eleganza-agent/proxy.rev
  rm -f "$manifest_file"
  log "代理节点配置已同步 (rev=${rev}, xray=${xray_active}, hy2=${hy2_active})"
  post_proxy_status "$rev" "synced" "配置已同步并运行" "$xray_active" "$hy2_active"
  return 0
}

self_update() {
  local tmp first
  case "$SELF_PATH" in
    ''|/dev/*|/proc/*) log "无法确定 Agent 自身路径，跳过自动更新"; return 1 ;;
  esac
  tmp="$(mktemp "$(dirname "$SELF_PATH")/.eleganza-agent.XXXXXX" 2>/dev/null)" || tmp="$(mktemp "${TMPDIR:-/tmp}/eleganza-agent.XXXXXX" 2>/dev/null)" || return 1
  if ! download_file "$AGENT_UPDATE_URL" "$tmp"; then
    log "Agent 更新下载失败: $AGENT_UPDATE_URL"
    rm -f "$tmp"
    return 1
  fi
  first="$(sed -n '1p' "$tmp" | tr -d '\r')"
  if [ "$first" != "#!/usr/bin/env bash" ] && [ "$first" != "#!/bin/bash" ]; then
    log "Agent 更新内容不合法，已放弃"
    rm -f "$tmp"
    return 1
  fi
  if [ "$(wc -c < "$tmp" 2>/dev/null || echo 0)" -lt 1000 ]; then
    log "Agent 更新内容过短，已放弃"
    rm -f "$tmp"
    return 1
  fi
  chmod 0755 "$tmp"
  if ! mv -f "$tmp" "$SELF_PATH"; then
    log "Agent 更新写入失败: $SELF_PATH"
    rm -f "$tmp"
    return 1
  fi
  log "Agent 脚本已更新，正在重启"
  if [ "$MODE" = "loop" ]; then
    exec "$SELF_PATH"
  fi
  return 0
}

run_once() {
  local payload attempt
  payload="$(build_payload)"
  if [ -z "$payload" ]; then
    log "采集失败：无法构造上报内容"
    return 1
  fi
  if [ "$MODE" = "print" ]; then
    printf '%s\n' "$payload"
    return 0
  fi
  for attempt in 1 2 3; do
    if post_report "$payload"; then
      log "上报成功"
      if [ "$PROXY_SYNC_REQUESTED" = "1" ]; then
        log "检测到代理节点配置变更，开始自动部署同步"
        sync_proxies || log "代理节点同步失败，将在下一轮重试"
      fi
      if [ "$UPDATE_REQUESTED" = "1" ]; then
        log "面板请求更新 Agent，开始自更新"
        self_update || log "Agent 自动更新失败，将在下一轮重试"
      fi
      return 0
    fi
    if [ "$attempt" -lt 3 ]; then
      log "上报失败（第 ${attempt} 次），$((attempt * 2)) 秒后重试"
      sleep $((attempt * 2))
    else
      log "上报失败（第 3 次），本轮放弃"
    fi
  done
  return 1
}

if [ -z "$ELEGANZA_URL" ] || [ -z "$ELEGANZA_TOKEN" ]; then
  echo "缺少 ELEGANZA_URL 或 ELEGANZA_TOKEN。参考 agent/eleganza-agent.env.example。" >&2
  echo "用法: ELEGANZA_URL=https://panel.example.com ELEGANZA_TOKEN=xxx $0 --once" >&2
  exit 2
fi

case "$ELEGANZA_TOKEN" in
  '<'*'>'|请替换*|CHANGE_ME|change_me|REPLACE_ME|replace_me)
    echo "ELEGANZA_TOKEN 仍是占位符：$ELEGANZA_TOKEN" >&2
    echo "请填写面板中该服务器的真实 agentKey。" >&2
    exit 2
    ;;
esac

if [ "$MODE" != "loop" ]; then
  run_once
  exit $?
fi

trap 'log "收到终止信号，退出"; exit 0' TERM INT
log "Eleganza agent v${VERSION} 启动：${ELEGANZA_URL%/} · 间隔 ${INTERVAL}s"
while true; do
  run_once || true
  sleep "$INTERVAL"
done
