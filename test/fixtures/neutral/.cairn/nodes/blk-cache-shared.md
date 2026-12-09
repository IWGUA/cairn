---
id: blk-cache-shared
kind: blocker
title: CI runner 之间缓存目录不共享
type: environment
status: resolved
resolvedBy:
  - exp-261202-02
aliases:
  - 共享缓存
  - cache sharing
  - 缓存不共享
date: 2026-12-02
---
# CI runner 之间缓存目录不共享

默认缓存键带 runner 临时目录，跨 runner 必然失效。共享缓存卷实验已解掉。
