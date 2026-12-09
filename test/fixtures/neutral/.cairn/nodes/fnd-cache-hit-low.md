---
id: fnd-cache-hit-low
kind: finding
title: 默认缓存键命中率仅 18%
confidence: high
conditions:
  - runner=small
  - jobs=2
  - cache=on
evidence:
  - runs://2026-12-02/cache-hit-rate.json
  - commit:9f3c2a1
date: 2026-12-02
---
# 默认缓存键命中率仅 18%

缓存键里带 runner 临时目录，跨 runner 几乎不命中。已排除统计口径问题。
