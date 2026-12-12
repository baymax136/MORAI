#!/bin/bash
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
node lib/manage-pairing.mjs regenerate
echo
read -r -p '按回车关闭窗口。'
