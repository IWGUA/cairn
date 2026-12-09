---
id: fnd-toolchain-no-gain
kind: finding
title: esbuild 整链替换无显著收益
confidence: high
conditions:
  - runner=small
  - jobs=2
evidence:
  - runs://2026-12-04/esbuild-a.json
  - runs://2026-12-04/esbuild-b.json
date: 2026-12-04
---
# esbuild 整链替换无显著收益

编译阶段确实更快，但整链被 IO 与测试阶段摊平，总时长几乎不变。
