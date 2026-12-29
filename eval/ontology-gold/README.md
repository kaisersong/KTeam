# 本体金标评测（R-1）

量的是同一模型、同一问题集下，给本体上下文与不给本体上下文的答案质量、
工具调用数与输入规模差异。管道与数据分离：steward 到位后只换问题集与种子，
不改运行器。

## 文件

- `gold-set.fictional.json`：问题集。字段：`id`、`question`、
  `expectedPoints`（正确答案必须包含的要点子串）、`forbiddenPoints`
  （错误/已被替代口径，命中即判错）、`sourceDefinitionIds`（来源定义引用，
  空数组表示应当拒答）、`category`。
- `seed.fictional.json`：种子定义，形状与生产 Context Pack 的条目一致
  （含状态、版本、审批与 steward 来源），经生产 `contextPack` 裁剪后进上下文：
  草稿不进、被替代决策带标注。
- `gates.json`：预注册门线（指标、阈值、冻结日期、出处）。阈值在真实模型
  首跑之前冻结；改阈值必须留新旧对照，不许事后改口径让数字过线。
- `results/`：每次运行的结果 JSON（格式见 `src/ontology/gold-eval.ts` 的
  `GoldRunResult`），含逐题判分、工具调用、输入字节、token 估算上界与门线判读。

当前问题集与种子全部虚构（`fictional: true`），不用真实群消息、不用真实经营
数字。未标注虚构且无 steward 签核引用的问题集会被运行器拒绝。

## 怎么跑

```sh
npm run build
node scripts/ontology-gold-eval.mjs            # 离线 stub，结果落 results/
node scripts/ontology-gold-eval.mjs --out /tmp/run.json
```

默认适配器是离线抽取式 stub：有上下文时只引用上下文里的现行定义，
无上下文时拒答。stub 跑通只证明管道与检索路径，不证明模型质量；
门线判读对真实模型才有意义。真实模型实现 `ModelAdapter` 接口
（`answer({question, context})`）后在脚本里替换，两臂必须同适配器、
同问题、同顺序，唯一变量是有无本体上下文。

## 指标口径

- 准确率：全部要点命中且无禁用口径的题数 / 总题数；要点召回率单独报。
- 工具调用数：有本体臂每题一次本体检索（`ontology_search` /
  `ontology_context_pack` 同等计数），加上适配器自报的调用数。
- token 数为估算：UTF-8 字节上界（与生产 `contextPack` 同口径），
  不是任何厂商分词器的实测值，结果文件里以 `tokenEstimateUpperBound` 标注。
- 延迟为本机实测毫秒，stub 延迟不代表真实模型。
