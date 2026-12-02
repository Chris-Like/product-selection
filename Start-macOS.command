#!/bin/bash
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "请先安装 Node.js 20.12 或更新版本（含 npm），再双击启动。"
elif node tools/launch.mjs; then
  exit 0
fi
read -r -p "按回车键关闭窗口…"
exit 1
