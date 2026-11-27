import assert from 'node:assert/strict';
import test from 'node:test';
import { queryFastMossViaCodex, readFastMossResult } from '../../app/server/fastmoss-codex.js';

const tool = {
  type: 'mcp_tool_call', server: 'fastmoss', tool: 'product_search', status: 'completed',
  arguments: { page: 1, pagesize: 10, keywords: 'pens', filter: { region: 'US' },
    orderby: [{ field: 'day7_units_sold', order: 'desc' }] },
  result: { structured_content: { list: [{
    product: { region: 'US', product_id: '1731969778477208162', title: 'Pens', floor_price: 4, currency_code: 'USD' },
    sales_summary: { last_7d_units_sold: 0 },
  }] } },
};
const event = (item) => JSON.stringify({ type: 'item.completed', item });

test('只接受匹配请求的真实 MCP 商品搜索结果', () => {
  const stdout = [
    event({ ...tool, server: 'other' }),
    event({ ...tool, arguments: { ...tool.arguments, page: 2 } }),
    event({ ...tool, type: 'agent_message', text: 'Model-generated result' }),
  ].join('\n');
  assert.equal(readFastMossResult(stdout, 'US', 'pens', 10), null);
  assert.equal(readFastMossResult(event(tool), 'US', 'different', 10), null);
  const [item] = readFastMossResult(event(tool), 'US', 'pens', 10);
  assert.equal(item.id, '1731969778477208162');
  assert.equal(item.units_sold, 0);
});

test('后台 CLI 保留已有 MCP 配置，通过结构化工具输出构建报告', async () => {
  const { data } = await queryFastMossViaCodex({ market: 'US', query: 'pens', limit: 10 }, {
    workspace: 'fixture-workspace', runner: async (_, args, opts) => {
      assert.equal(opts.cwd, 'fixture-workspace');
      assert.equal(opts.windowsHide, true);
      assert(args.includes('--json'));
      assert(!args.includes('--ignore-user-config'));
      return { stdout: event(tool) };
    },
  });
  assert.equal(data.tool, 'FastMoss MCP 商品搜索');
  assert.equal(data.items.length, 1);
});
