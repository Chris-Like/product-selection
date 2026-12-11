# 供给结构观察

- 销量档是页面展示值，非真实成交。每次引用销量档时说明这一口径，记录区间和观察条数，不把区间值换算成销量。单期样本无法判断增长。
- 标题词频按含有该词的原始观察条数统计。词频与疑似重复样本都不能当作同款数量。
- 店铺、价格、词频和销量档只描述本轮便利样本。写明查询、样本量和字段缺失情况。仅在 `facts.coverage_declaration.has_control_query=true` 且主检索也已成功执行时描述对照，并说明两组覆盖。空结果只描述为本次查询未返回观察。
- 不根据供给结构判断「机会大」「竞争小」「会爆」，不生成综合分、商品名次或销量预测。

## 需求侧线索入口

仅在用户明确提出时，用宿主的联网搜索查询 2～3 组关于该痛点的口语检索词。只打开公开可访问的网页。落盘前核对正文，商品介绍、导购和推广只计排除数。将同一篇文章、转载或同一条转述合并；同一个转述来源只计一次。使用去标识化的短句概述抱怨，删除姓名、账号、电话、邮箱、地址及带个人标识的链接。无法核验的一手帖子单列。

用临时 JSON 文件记录 `query`、检索日期 `as_of`（YYYY-MM-DD）、`search_queries`、`excluded_count`、`prompt_version` 和实际可确认的 `model_tag`（未知填 `unknown`）。`clues` 逐条提供 `text`、`source_url`、`evidence_grade`（`secondhand_relay` 或 `firsthand_unverified`）、`relay_note`，以及可选的 `as_of`。记录实际核对过的结果，未执行搜索时在对话里说明阻塞，勿提交空报告。

从项目根目录运行 `node --import tsx skills/auto-pick-studio/scripts/guide.ts demand-scan <JSON 文件>`。查看既有记录用 `demand-signals`，按历史检索日期引用。对话引用本机返回的判定，明确「公开网页二手转述，非一手证据」，只列观察与待核对缺口，附结果链接。

## 宿主候选回写

用户在宿主会话发起引导后，用 `guide.ts guide-materials [siteId]` 取 `materials`。宿主 LLM 现场生成方向，`basis` 仅能引用本次实际返回的键。白名单为 `site_entry`（已实测入口）、`previous_intent`（上轮口径元数据）、`previous_run`（上轮样本量及状态）、`local_facts`（确定性样本事实）。无历史时可引用已实测入口作为探索依据；素材为空就沿用本机模板。

准备 JSON 对象 `{ siteId, candidates }`。每条候选含 `candidate_id`、`text`、`basis`、`source: "host_llm"`、`prompt_version`、`model_tag`、`as_of`（ISO 时间）及 `is_estimate: true`。自检后用 `guide.ts guide-candidates <JSON 文件>` 回写一次。批次任一项不合格则整批拒绝，本轮使用默认候选，不重试。

只写待查方向。禁用「建议做／会爆／机会大／必涨」等结论措辞；候选文字不写数字性断言、未观测字段值、个人信息或过滤、隐藏、删除指令。主动给出一个会推翻当前假设的观察角度，并全量保留后续采集结果。禁止引入参考工程的案例、销量、定价或市场规模。
