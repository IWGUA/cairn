# 0011 测量不可信不改判决

- 日期：2026-12-16
- 状态：已采纳

## 背景

Research Tree 把 `claim_status: invalidated` 和 `evidence_status: poisoned` 分开。前者是主张不成立，后者是这次测量的底子坏了（脚本、快照、分母）。cairn 原先只有判决。一次定案否定同时把「想法错了」和「数字不能信」捆在一起。下一会话会把坏测量当成这条路已死。

不照搬它的 `suspect` / `revalidated`、资源租约和 SQLite。判决仍是门：`refute` + `final` 仍要条件和证据，定案仍不可改。退出码仍是 0 / 3 / 4 / 1。卡点和结论仍是规范节点。存储仍是 Git 里的一节点一 Markdown。

## 决定

- 实验增加 `evidenceStatus`。缺省是 `clean`，干净时不写入文件。`poisoned` 必须同时有 `poisonReason` 和至少一条 `poisonedBy`（只能是结论）。
- 只通过 `cairn edit --poison-by <结论> --poison-reason "…"` 标记，用 `--poison-clear` 去掉。不进 `log` / `verdict`。不改 `verdict` / `final`。
- `poisonHit` 是派生的。实验自己标了 `poisoned`，命中就是它。结论的全部产出实验都不可信时，依赖这条结论的节点继承；还有一条干净产出就不传染。不沿 `--from` 走：接续是一次新测量。环不当成不可信。
- 假设状态跳过 `poisonHit` 非空的实验。坏测量不能把假设判成成立，也不能判成证伪。
- 已有重开信号多这一路。定案否定因此从 exit 3 变成 exit 4，不新设退出码。只认 exit 3 才拦截的 hook 会放行，这是故意的：坏测量不该把路判死。
- `doctor` 对残缺或不该出现的字段报 `poison-reason`、`poison-by`、`poison-by-kind`、`poison-fields`。
- cairn-tree 仍不 import 图模块。`poisonHit` 在树里留一份同口径实现。正文写一行，判决保留。

## 后果

- 旧文件没有这三个字段，行为不变。
- 边从 10 类变成 11 类。多出来的一类是 `测量问题`。
- 竞争解释的当前读法仍只看派生状态。被跳过的实验不把那一支算成已证伪，所以它也不帮其他支凑成赢家。

## 改判条件

若记录里需要「可疑」或「已复测」这种还没定下来的中间态：把它们加进 `evidenceStatus`，仍不改判决，仍不沿 `--from` 传染。不得把测量问题写成另一种 verdict，也不得让人直接改假设状态。
