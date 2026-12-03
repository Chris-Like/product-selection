#!/bin/bash
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "请先安装 Node.js 20.12 或更新版本（含 npm），再双击启动。"
else
  launch_status=75
  if [ -f node_modules/tsx/package.json ]; then
    node --import tsx tools/launch.ts
    launch_status=$?
    [ "$launch_status" -eq 0 ] && exit 0
  fi
  if [ "$launch_status" -eq 75 ] && npm ci --include=optional; then
    node --import tsx tools/launch.ts --dependencies-installed && exit 0
  fi
fi
read -r -p "按回车键关闭窗口…"
exit 1
