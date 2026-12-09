---
id: fnd-parallel-saturate
kind: finding
title: 测试并行 4 路后收益饱和
confidence: medium
conditions:
  - runner=small
  - jobs=4
evidence:
  - runs://2026-12-03/jobs4.json
  - commit:b4d5e6f
date: 2026-12-03
---
# 测试并行 4 路后收益饱和

4 路总时长 4.1 分钟；再往上受配额与调度开销限制。
