import assert from 'node:assert/strict';
import test from 'node:test';
import { codexLaunchUrl, researchPrompt, setupPrompt } from '../../app/web/lib/provider-launch.ts';

test('正式调研保留站点、用户选择的窗口与样本数，并携带回传标识', () => {
  const requestId = '9987f421-312d-49ba-ba42-a138ce408daa';
  const prompt = researchPrompt({
    provider: 'FastMoss', platform: 'tiktok_shop', market: '美国站', query: '杯子 & 收纳',
    requestId, days: 30, limit: 20,
  });
  const url = new URL(codexLaunchUrl({ workspace: 'C:/工作区/选品台' }, prompt));
  assert.equal(url.searchParams.get('path'), 'C:/工作区/选品台');
  assert.equal(url.searchParams.get('prompt'), prompt);
  assert.match(prompt, /最多 20 条.*最近 30 天/);
  assert.match(prompt, new RegExp(requestId));
  assert.match(prompt, /杯子 & 收纳/);
});

test('试查为三条样本，配置阶段检查现有设置并保留用户授权步骤', () => {
  const prompt = researchPrompt({ provider: 'LinkFox', platform: 'amazon', market: '美国站', query: '文具',
    requestId: 'test-request', verify: true });
  assert.match(prompt, /连接验证/);
  assert.match(prompt, /最多 3 条/);
  const setup = setupPrompt('FastMoss', 'codex');
  assert.match(setup, /仅在缺失时执行/);
  assert.match(setup, /由我确认授权/);
  assert.match(setupPrompt('LinkFox', 'workbuddy'), /partners\/workbuddy/);
});
