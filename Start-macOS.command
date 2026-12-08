#!/bin/bash
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
check_node() {
  command -v npm >/dev/null 2>&1 &&
    node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major>20||(major===20&&minor>=12)?0:1)' >/dev/null 2>&1
}
if ! check_node && command -v brew >/dev/null 2>&1; then
  echo "正在通过 Homebrew 准备 Node.js 和 npm…"
  if brew list --versions node >/dev/null 2>&1; then
    brew upgrade node
  else
    brew install node
  fi
  brew_node_prefix="$(brew --prefix node)"
  export PATH="$brew_node_prefix/bin:$PATH"
  hash -r
fi
if check_node; then
  launch_status=75
  if [ -f node_modules/tsx/package.json ]; then
    node --import tsx tools/launch.ts
    launch_status=$?
    [ "$launch_status" -eq 0 ] && exit 0
  fi
  if [ "$launch_status" -eq 75 ] && npm ci --include=optional; then
    node --import tsx tools/launch.ts --dependencies-installed && exit 0
  fi
else
  echo "未找到可用的 Node.js 和 npm。请从 https://nodejs.org/ 安装 Node.js LTS 后重新启动。"
fi
read -r -p "按回车键关闭窗口…"
exit 1
