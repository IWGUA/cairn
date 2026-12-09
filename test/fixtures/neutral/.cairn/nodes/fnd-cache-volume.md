---
id: fnd-cache-volume
kind: finding
title: 共享缓存卷把命中率提到 85%
confidence: high
conditions:
  - runner=small
  - jobs=2
  - cache=shared-volume
evidence:
  - runs://2026-12-02/shared-volume.json
date: 2026-12-02
---
# 共享缓存卷把命中率提到 85%

命中时构建 2.6 分钟。代价是需要维护缓存卷的清理策略。
