---
id: fnd-timeout-8
kind: finding
title: 构建超时 8 分钟足够
confidence: medium
conditions:
  - runner=small
  - jobs=2
  - timeout=8
evidence:
  - runs://2026-12-05/timeout-8.json
date: 2026-12-05
---
# 构建超时 8 分钟足够

当时 18/20 次在 8 分钟内完成，但没覆盖共享缓存卷的首次冷启动。
