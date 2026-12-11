/** 查看任务态与逐站状态。需先运行 start.ts。 */
import { findRunningService } from '../../../app/server/service-instance.ts';

try {
  const service = await findRunningService();
  if (!service) throw new Error('本机服务未启动');
  const { base } = service;
  const [stateR, taskR, sitesR] = await Promise.all([
    fetch(`${base}/api/state`),
    fetch(`${base}/api/capture/status`),
    fetch(`${base}/api/sites`),
  ]);
  const state = await stateR.json();
  const task = await taskR.json();
  const sites = await sitesR.json();
  console.log(`服务：已连接 · schema ${state.data?.schemaVersion ?? '未知'} · 运行中 ${state.data?.running ? '是' : '否'}`);
  console.log(`任务：${task.data?.state || '未知'} ${task.data?.message || ''}`);
  for (const s of task.data?.sites || []) {
    console.log(`  ${s.name || s.site_id}: ${s.status}${s.reason ? ` — ${s.reason}` : ''}`);
  }
  console.log(`站点：${(sites.data || []).map((s) => `${s.site_id}(${s.enabled ? '启用' : '停用'}/${s.auth_status})`).join('、') || '无'}`);
} catch {
  console.error('连不上本机服务。先运行：node --import tsx skills/auto-pick-studio/scripts/start.ts');
  process.exitCode = 1;
}
