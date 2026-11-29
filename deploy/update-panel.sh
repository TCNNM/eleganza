#!/usr/bin/env bash
# Eleganza 面板一键更新（GitHub main）
#
# 用法：
#   curl -fsSL https://raw.githubusercontent.com/TCNNM/eleganza/refs/heads/main/deploy/update-panel.sh \
#     | sudo bash
#
# 可选环境变量：
#   ELEGANZA_DIR=/opt/eleganza       安装目录
#   ELEGANZA_SERVICE=eleganza        服务名
#   ELEGANZA_UPDATE_REF=main         更新分支（默认 main）
set -euo pipefail

INSTALL_DIR="${ELEGANZA_DIR:-/opt/eleganza}"
SERVICE="${ELEGANZA_SERVICE:-eleganza}"
REF="${ELEGANZA_UPDATE_REF:-main}"
TARBALL_URL="https://codeload.github.com/TCNNM/eleganza/tar.gz/refs/heads/${REF}"

usage() {
  cat <<'USAGE'
用法:
  curl -fsSL https://raw.githubusercontent.com/TCNNM/eleganza/refs/heads/main/deploy/update-panel.sh | sudo bash

可选环境变量:
  ELEGANZA_DIR=/opt/eleganza       安装目录
  ELEGANZA_SERVICE=eleganza        服务名
  ELEGANZA_UPDATE_REF=main         更新分支
USAGE
}

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  usage
  exit 0
fi

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "请用 root 运行（sudo）。" >&2
  exit 1
fi

if [ ! -f "$INSTALL_DIR/server.mjs" ] || [ ! -f "$INSTALL_DIR/package.json" ]; then
  echo "$INSTALL_DIR 不像 Eleganza 安装目录，已停止。" >&2
  exit 1
fi

if ! command -v systemctl >/dev/null 2>&1; then
  echo "当前系统没有 systemd，无法安全重启面板服务。" >&2
  exit 1
fi

fetch_file() {
  local url="$1"
  local output="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --retry-delay 1 --max-time 60 "$url" -o "$output"
    return
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -qO "$output" --timeout=60 --tries=3 "$url"
    return
  fi
  echo "需要 curl 或 wget。" >&2
  return 1
}

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="/root/eleganza-update-${STAMP}.tar.gz"

echo "==> 备份配置和数据"
BACKUP_ITEMS=()
[ -f "$INSTALL_DIR/config.json" ] && BACKUP_ITEMS+=(config.json)
[ -d "$INSTALL_DIR/data" ] && BACKUP_ITEMS+=(data)
if [ "${#BACKUP_ITEMS[@]}" -gt 0 ]; then
  tar -czf "$BACKUP" -C "$INSTALL_DIR" "${BACKUP_ITEMS[@]}"
  echo "    备份: $BACKUP"
else
  echo "    没有找到 config.json 或 data，跳过备份"
fi

echo "==> 下载 GitHub $REF"
fetch_file "$TARBALL_URL" "$TMP_DIR/app.tar.gz"
tar -xzf "$TMP_DIR/app.tar.gz" -C "$TMP_DIR"
SRC_DIR="$(find "$TMP_DIR" -maxdepth 1 -type d -name 'eleganza-*' | head -1)"
if [ -z "$SRC_DIR" ] || [ ! -f "$SRC_DIR/server.mjs" ]; then
  echo "下载内容不合法，已停止。" >&2
  exit 1
fi

# 配置和历史数据永远保留现有版本。
rm -f "$SRC_DIR/config.json"
rm -rf "$SRC_DIR/data"

echo "==> 停止面板服务"
systemctl stop "$SERVICE" >/dev/null 2>&1 || true

echo "==> 更新文件"
cp -a "$SRC_DIR"/. "$INSTALL_DIR"/
if id -u eleganza >/dev/null 2>&1; then
  chown -R eleganza:eleganza "$INSTALL_DIR"
fi

echo "==> 启动面板服务"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1 || true
if ! systemctl restart "$SERVICE"; then
  echo "面板启动失败，最近日志：" >&2
  journalctl -u "$SERVICE" -n 60 --no-pager >&2 || true
  echo "配置和数据备份: $BACKUP" >&2
  exit 1
fi

sleep 2
if ! systemctl is-active --quiet "$SERVICE"; then
  echo "面板服务没有保持运行。" >&2
  journalctl -u "$SERVICE" -n 60 --no-pager >&2 || true
  echo "配置和数据备份: $BACKUP" >&2
  exit 1
fi

echo
echo "更新完成。"
echo "版本: $(sed -n 's/^[[:space:]]*\"version\":[[:space:]]*\"\([^\"]*\)\".*/\1/p' "$INSTALL_DIR/package.json" | head -1)"
echo "服务: $(systemctl is-active "$SERVICE")"
echo "日志: journalctl -u $SERVICE -f"
echo "配置和数据备份: $BACKUP"
