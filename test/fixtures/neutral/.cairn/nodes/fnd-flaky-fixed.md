---
id: fnd-flaky-fixed
kind: finding
title: 隔离 3 个 flaky 用例后测试结果稳定
confidence: high
conditions:
  - runner=small
  - jobs=2
evidence:
  - runs://2026-12-03/flaky-quarantine.json
date: 2026-12-03
---
# 隔离 3 个 flaky 用例后测试结果稳定

连续 20 次没有随机失败，可以开始测并行度。
