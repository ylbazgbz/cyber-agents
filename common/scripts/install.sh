#!/usr/bin/env bash
# 安装平台依赖：server（仓库根）与 ui。
# 只负责装依赖，不构建、不启动；构建与启停见 common/scripts/server.mjs。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# 依赖指纹：package.json + lock 的内容哈希。server.mjs 用它判断"要不要重装"。
# 与 common/scripts/server.mjs 的 depsFingerprint 保持一致，改了要一起改。
# （server.sh 只是 server.mjs 的薄壳，不再自己查依赖。）
deps_fingerprint() { # $1 目录
  # 用 node 计算哈希，不依赖 GNU coreutils 的 sha256sum（macOS 默认没有）。与 server.mjs 的 depsFingerprint 逐字节一致。
  node -e '
    const { createHash } = require("node:crypto");
    const { readFileSync } = require("node:fs");
    const path = require("node:path");
    const dir = process.argv[1];
    const hash = createHash("sha256");
    ["package.json", "package-lock.json"].forEach((file, index) => {
      if (index > 0) hash.update("\0");
      try { hash.update(readFileSync(path.join(dir, file))); } catch {}
    });
    process.stdout.write(hash.digest("hex"));
  ' "$1"
}

# 显式 --include=dev：NODE_ENV=production 时 npm 会跳过 devDependencies，而 tsc 就在里面。
echo "Installing server deps..."
npm --prefix "$ROOT_DIR" install --include=dev

echo "Installing UI deps..."
npm --prefix "$ROOT_DIR/common/ui" install --include=dev

# 装完记下指纹。用内容而不是时间戳：lock 被无关的重写（比如一次没跑完的 install）不该
# 让 server.mjs 误判依赖过期。
for dir in "$ROOT_DIR" "$ROOT_DIR/common/ui"; do
  deps_fingerprint "$dir" > "$dir/node_modules/.deps-fingerprint"
done

echo "Done. Start with: npm start"
