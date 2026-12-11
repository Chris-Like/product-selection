/** 触发一轮采集（与页面「采集」按钮共用同一入口）。需先运行 start.ts。 */
import { findRunningService } from '../../../app/server/service-instance.ts';

try {
  const service = await findRunningService();
  if (!service) throw new Error('本机服务未启动');
  const { base } = service;
  const boot = await fetch(`${base}/api/bootstrap`);
  const token = (await boot.json()).data?.token;
  const r = await fetch(`${base}/api/capture`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-auto-pick-token': token }, body: '{}',
  });
  const out = await r.json();
  if (!out.ok) {
    console.error(`${out.message || '采集没跑起来'} · ${out.hint || ''}`);
    process.exitCode = 1;
  } else {
    console.log(`本轮状态：${out.data.state}`);
    for (const s of out.data.results || []) {
      console.log(`  ${s.name || s.site_id}: ${s.status}${s.reason ? ` — ${s.reason}` : ''}`);
    }
  }
} catch {
  console.error('连不上本机服务。先运行：node --import tsx skills/auto-pick-studio/scripts/start.ts');
  process.exitCode = 1;
}
