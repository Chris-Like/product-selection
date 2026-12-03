# 外部选品调研工作流

## 选择来源

- 用户明确要求 FastMoss，或目标是 TikTok Shop 机会探索时，使用宿主里已授权的 FastMoss MCP。先明确站点、类目或关键词、统计时间窗。只调用商品搜索、榜单等只读工具。
- 用户明确要求 LinkFox，或目标是 Amazon 等跨境市场、1688 货源时，使用宿主中实际可用且已授权的 LinkFox 选品、商品、货源技能。WorkBuddy 也可以使用已授权、确实暴露相同查询能力的 LinkFox 连接器。
- 国内购买优先查淘宝联盟或导入授权 CSV，原页用于候选核验。遇到市场不明、来源缺失或权限不足，说明缺口。切换数据来源前先征得用户同意。

## 调研前与结果处理

列出将查询的市场、词和时间窗，按用户确认的计划或明确的查询请求执行。向提供商传递查询所需的业务参数。数据源的 OAuth、API Key、店铺及广告授权在其宿主界面管理。

在对话先展示候选与依据。保留原币种、展示价或批发价等口径，销量使用来源口径。用户需要在工作台复核时，把实际返回的商品映射为下列 JSON，保存到项目的忽略目录 `data/`，通过本机桥接导入。报告只记录一组提供商、平台、市场与时间窗，最多 50 条。同一轮涉及不同来源或市场时分别保存。

```json
{
  "provider": "fastmoss",
  "platform": "tiktok_shop",
  "market": "US",
  "query": "查询词或榜单条件",
  "tool": "实际使用的工具名",
  "window": "实际统计日期或时间范围",
  "request_id": null,
  "coverage": "实际查询条件、排序、页数或返回上限",
  "caveat": "一个反例、证据缺口或需要进一步核对的点",
  "items": [{
    "id": "来自工具的商品 ID",
    "title": "来自工具的商品标题",
    "title_zh": "商品原标题的中文译文，保留规格、数量和用途",
    "url": "工具返回的平台商品原页",
    "source_url": "工具返回的数据源商品详情页",
    "price": null,
    "currency": null,
    "price_type": null,
    "units_sold": null,
    "sales_basis": null,
    "sales_is_estimate": null
  }]
}
```

用 `node --import tsx skills/auto-pick-studio/scripts/guide.ts import-research data/provider-report.json` 导入，并把返回的 `workbench_url` 发给用户。缺失的指标使用 `null`，保留商品 ID 或来源链接。空结果用自然语言报告，无须导入。外部数据记录为宿主回传，来源指标未经本项目独立核验。

从网页发起时，必须原样回传请求里的 `request_id`，网页据此识别本轮结果。使用工具实际返回的窗口与口径。若工具不支持请求窗口，记录实际窗口。窗口不存在或工具未说明时填写「未知」。`sales_basis` 可填写「过去 7 天商品销量」一类的具体定义。只有数据源明确标记为估算时将 `sales_is_estimate` 记为 `true`，明确标记为实测时记为 `false`。其余情况留空。搜索样本只说明本次检索所见，覆盖未知时说明缺口。

配置入口见 [双宿主接入说明](../../../hosts/provider-integrations.md)。
