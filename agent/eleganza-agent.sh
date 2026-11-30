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
SELF_PATH="${BASH_SOURCE[0]:-$0}"
case "$SELF_PATH" in
  /*) ;;
  *) SELF_PATH="$(cd "$(dirname "$SELF_PATH")" 2>/dev/null && pwd)/$(basename "$SELF_PATH")" ;;
esac
SELF_PATH="$(readlink -f "$SELF_PATH" 2>/dev/null || printf '%s' "$SELF_PATH")"
ISP_TARGETS="${ELEGANZA_ISP:-ct=bj:bj-ct-v4.ip.zstaticcdn.com:80,sh:sh-ct-v4.ip.zstaticcdn.com:80,gd:gd-ct-v4.ip.zstaticcdn.com:80 cu=bj:bj-cu-v4.ip.zstaticcdn.com:80,sh:sh-cu-v4.ip.zstaticcdn.com:80,gd:gd-cu-v4.ip.zstaticcdn.com:80 cm=bj:bj-cm-v4.ip.zstaticcdn.com:80,sh:sh-cm-v4.ip.zstaticcdn.com:80,gd:gd-cm-v4.ip.zstaticcdn.com:80}"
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

# NodeQuality / NetQuality TCP delay probe:
# Primary: mtr -4 --tcp -P <port> -c 1 -f 100 -C -G 1 -s 1400 <host> (TCP 1400B large-packet RTT)
# Fallback: curl TCP connect minus DNS lookup, or bash /dev/tcp.
nq_probe_method() {
  if command -v mtr >/dev/null 2>&1; then
    printf 'mtr-tcp-1400'
  else
    printf 'tcp'
  fi
}

tcp_connect_ms() {
  local host="$1" port="$2" out val seconds connect lookup start end
  if command -v mtr >/dev/null 2>&1; then
    out="$(timeout 4 mtr -4 --tcp -P "$port" -c 1 -f 100 -C -G 1 -s 1400 "$host" 2>/dev/null || true)"
    val="$(printf '%s' "$out" | tr -d '\r\n' | awk -F',' '{print $24}')"
    case "$val" in
      ''|0|0.0|0.00) ;;
      *)
        if awk -v v="$val" 'BEGIN { exit !(v + 0 > 0 && v + 0 < 10000) }'; then
          awk -v v="$val" 'BEGIN { printf "%.1f", v + 0 }'
          return
        fi
        ;;
    esac
  fi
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

# Measures one ISP across one or more comma-separated targets (e.g. bj:host:80,sh:host:80,gd:host:80)
# Prints {"key":..,"ms":..,"loss":..,"jitter":..,"method":..,"regions":{...}}
measure_isp() {
  local key="$1" spec="$2" method
  method="$(nq_probe_method)"
  local tmp_isp
  tmp_isp="$(mktemp -d 2>/dev/null || echo "/tmp/eleganza-isp-${key}.$$")"
  mkdir -p "$tmp_isp"

  local IFS_OLD="$IFS" item region addr host port idx=0
  IFS=','
  for item in $spec; do
    idx=$((idx + 1))
    region=""
    addr="$item"
    case "$item" in
      bj:*|sh:*|gd:*)
        region="${item%%:*}"
        addr="${item#*:}"
        ;;
    esac
    host="${addr%:*}"
    port="${addr##*:}"
    [ "$host" = "$addr" ] && port=80
    case "$port" in ''|*[!0-9]*) port=80 ;; esac
    (
      local i value
      for i in $(seq 1 "$ISP_SAMPLES"); do
        value="$(tcp_connect_ms "$host" "$port")"
        if [ -n "$value" ]; then
          printf '%s %s\n' "${region:-node$idx}" "$value"
        else
          printf '%s LOST\n' "${region:-node$idx}"
        fi
      done
    ) > "$tmp_isp/r_${idx}" &
  done
  IFS="$IFS_OLD"
  wait

  awk -v key="$key" -v method="$method" '
    {
      reg = $1; val = $2; total++
      reg_tot[reg]++
      if (val != "LOST" && val + 0 > 0) {
        ok++; sum += val; vals[ok] = val + 0
        reg_ok[reg]++; reg_sum[reg] += val + 0
      }
    }
    END {
      if (total == 0) {
        printf "{\"key\":\"%s\",\"ms\":null,\"loss\":100,\"jitter\":null,\"method\":\"%s\"}", key, method
        exit
      }
      loss = int(((total - ok) * 100 / total) + 0.5)
      if (ok > 0) {
        avg = sum / ok
        ms_str = sprintf("%.1f", avg)
        if (ok > 1) {
          jdiff = 0
          for (i = 2; i <= ok; i++) {
            d = vals[i] - vals[i - 1]
            if (d < 0) d = -d
            jdiff += d
          }
          jit_str = sprintf("%.1f", jdiff / (ok - 1))
        } else {
          jit_str = "0.0"
        }
      } else {
        ms_str = "null"
        jit_str = "null"
      }
      reg_json = ""
      sep = ""
      for (r in reg_tot) {
        if (r == "bj" || r == "sh" || r == "gd") {
          rv = (reg_ok[r] > 0) ? sprintf("%.1f", reg_sum[r] / reg_ok[r]) : "null"
          reg_json = reg_json sep sprintf("\"%s\":%s", r, rv)
          sep = ","
        }
      }
      if (reg_json != "") {
        printf "{\"key\":\"%s\",\"ms\":%s,\"loss\":%d,\"jitter\":%s,\"method\":\"%s\",\"regions\":{%s}}", key, ms_str, loss, jit_str, method, reg_json
      } else {
        printf "{\"key\":\"%s\",\"ms\":%s,\"loss\":%d,\"jitter\":%s,\"method\":\"%s\"}", key, ms_str, loss, jit_str, method
      }
    }
  ' "$tmp_isp"/r_* 2>/dev/null
  rm -rf "$tmp_isp"
}

collect_isp() {
  local entry key spec tmp output sep file
  case "$ISP_TARGETS" in ''|off|OFF|0|none) return ;; esac
  tmp="$(mktemp -d 2>/dev/null || echo "/tmp/eleganza-isp.$$")"
  mkdir -p "$tmp"
  for entry in $ISP_TARGETS; do
    key="${entry%%=*}"
    spec="${entry#*=}"
    case "$key" in ct|cu|cm) ;; *) continue ;; esac
    measure_isp "$key" "$spec" > "$tmp/$key" &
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

  local cyc_today_rx=0 cyc_today_tx=0 cyc_month_rx=0 cyc_month_tx=0 cyc_src="nic"
  set -- $(collect_nic_cycle "$nic" "$rx2" "$tx2")
  cyc_today_rx="${1:-0}"; cyc_today_tx="${2:-0}"; cyc_month_rx="${3:-0}"; cyc_month_tx="${4:-0}"; cyc_src="${5:-nic}"

  payload="$(cat <<EOF
{"hostname":"$(json_escape "$host")","platform":"$(json_escape "$platform")","kernel":"$(json_escape "$kernel")","agentVersion":"$VERSION","publicIp":"$(json_escape "$public_ip")","location":$location_json,"uptimeSeconds":$uptime,"cpu":{"usage":$cpu_usage,"cores":$cores,"model":"$(json_escape "$cpu_model")"},"memory":{"total":$((mem_total_kb * 1024)),"used":$mem_used},"disks":[$disks],"net":{"iface":"$(json_escape "$nic")","source":"$(json_escape "$cyc_src")","rxBytes":$rx2,"txBytes":$tx2,"rxRate":$rx_rate,"txRate":$tx_rate,"todayRx":$cyc_today_rx,"todayTx":$cyc_today_tx,"monthRx":$cyc_month_rx,"monthTx":$cyc_month_tx},"load":[$load1,$load5,$load15],"services":[$services],"isp":[$isp]}
EOF
)"
  printf '%s' "$payload"
}

post_report() {
  local payload="$1" output status
  UPDATE_REQUESTED=0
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
    return 0
  fi
  echo "需要 curl 或 wget" >&2
  return 2
}

download_file() {
  local url="$1" output="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --max-time 30 "$url" -o "$output"
    return
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -qO "$output" --timeout=30 --tries=2 "$url"
    return
  fi
  return 1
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
