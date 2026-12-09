---
id: fnd-baseline-repro
kind: finding
title: 基线冷构建 11.5 分钟可稳定复现
confidence: high
conditions:
  - runner=small
  - jobs=2
evidence:
  - runs://2026-12-01/baseline/summary.json
  - commit:1a2b3c4
date: 2026-12-01
---
# 基线冷构建 11.5 分钟可稳定复现

5 次冷构建中位数 11.5 分钟，方差小于 20 秒。后续实验都以它为基线。
