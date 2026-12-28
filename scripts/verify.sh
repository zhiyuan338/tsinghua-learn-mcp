#!/usr/bin/env bash
# 核对所有依赖的 npm 签名，以及 learnX 库的构建来源。
# npm 偶尔会误报证明无效（原因未明），所以最多试三次；真被篡改的包每次都通不过。
set -euo pipefail
for attempt in 1 2 3; do
  if npm audit signatures; then
    exec node scripts/lib.mjs verify
  fi
  echo "第 $attempt 次签名核对没有通过"
  sleep 10
done
exit 1
