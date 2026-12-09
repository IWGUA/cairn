---
id: fnd-incremental-broken
kind: finding
title: 增量编译在 monorepo 中频繁失效
confidence: medium
conditions:
  - runner=small
  - jobs=2
evidence:
  - runs://2026-12-04/incremental.json
  - commit:c7d8e9f
date: 2026-12-04
---
# 增量编译在 monorepo 中频繁失效

缓存键没有覆盖 workspace 链接，改动经常触发全量重建。
