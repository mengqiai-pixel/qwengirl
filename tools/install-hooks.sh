#!/bin/sh
# 安装本地 pre-commit 钩子：提交前自动跑 tools/check-secrets.js
cd "$(dirname "$0")/.." || exit 1
cp tools/pre-commit .git/hooks/pre-commit
chmod +x .git/hooks/pre-commit
echo "已安装 pre-commit 钩子"
