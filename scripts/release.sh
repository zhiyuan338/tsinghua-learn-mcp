#!/usr/bin/env bash
# 打包当前提交并建立 GitHub Release。文件名固定，安装地址才能始终指向最新版。
set -euo pipefail
version=$(node -p "require('./package.json').version")
npm pack --silent
mv "tsinghua-learn-mcp-$version.tgz" tsinghua-learn-mcp.tgz
sha256sum tsinghua-learn-mcp.tgz > tsinghua-learn-mcp.tgz.sha256
if [ $# -gt 0 ]; then notes=(--notes "$1"); else notes=(--generate-notes); fi
gh release create "v$version" --target "$(git rev-parse HEAD)" --title "v$version" "${notes[@]}" \
  tsinghua-learn-mcp.tgz tsinghua-learn-mcp.tgz.sha256
