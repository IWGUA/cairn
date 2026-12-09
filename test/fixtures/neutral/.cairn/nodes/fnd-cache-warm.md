---
id: fnd-cache-warm
kind: finding
title: 缓存命中时构建降到 2.8 分钟
confidence: high
conditions:
  - runner=small
  - jobs=2
  - cache=on
evidence:
  - runs://2026-12-01/cache-warm/summary.json
date: 2026-12-01
---
# 缓存命中时构建降到 2.8 分钟

前提是缓存真的命中；生产 CI 的命中率另测。
