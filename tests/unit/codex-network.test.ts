import assert from 'node:assert/strict';
import test from 'node:test';
import { windowsHttpsProxy } from '../../app/server/codex-network.ts';

const registry = (enabled: boolean, server: string) => [
  `    ProxyEnable    REG_DWORD    ${enabled ? '0x1' : '0x0'}`,
  `    ProxyServer    REG_SZ    ${server}`,
].join('\r\n');

test('启用 Windows 本机代理时识别通用地址和独立 HTTPS 代理', () => {
  assert.equal(windowsHttpsProxy(registry(true, '127.0.0.1:7897')), 'http://127.0.0.1:7897');
  assert.equal(windowsHttpsProxy(registry(true, 'http=127.0.0.1:8000; https=localhost:7897')), 'http://localhost:7897');
  assert.equal(windowsHttpsProxy(registry(true, 'https=[::1]:7897')), 'http://[::1]:7897');
});

test('关闭代理、配置 PAC 或指定非本机及含凭据的代理时保留原路由', () => {
  assert.equal(windowsHttpsProxy(registry(false, '127.0.0.1:7897')), null);
  assert.equal(windowsHttpsProxy(registry(true, '127.0.0.1:7897') + '\r\n    AutoConfigURL    REG_SZ    https://example.com/proxy.pac'), null);
  assert.equal(windowsHttpsProxy(registry(true, 'proxy.example.com:7897')), null);
  assert.equal(windowsHttpsProxy(registry(true, 'user:secret@127.0.0.1:7897')), null);
  assert.equal(windowsHttpsProxy(registry(true, 'http=127.0.0.1:7897')), null);
});
