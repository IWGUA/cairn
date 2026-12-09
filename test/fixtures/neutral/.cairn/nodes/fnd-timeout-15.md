---
id: fnd-timeout-15
kind: finding
title: 缓存冷启动下构建超时需 15 分钟
confidence: high
conditions:
  - runner=small
  - jobs=2
  - timeout=15
supersedes:
  - fnd-timeout-8
evidence:
  - runs://2026-12-05/timeout-15.json
  - commit:d1e2f3a
date: 2026-12-05
---
# 缓存冷启动下构建超时需 15 分钟

共享缓存卷首次冷启动时，2/20 次超过 8 分钟。旧的 8 分钟结论只适用于纯冷缓存。
