/**
 * 唯一写入口下游：串行 + commandId 幂等 + 未完成命令落盘重放。
 * MV3 worker 会被回收，纯内存队列必丢未完成复合操作，故 pending 状态落盘。
 */
import { failure } from '../shared/errors.js';

export function createCommandBus({ commands, handlers, onChanged }) {
  let tail = Promise.resolve();

  async function execute(command) {
    if (!command || !command.commandId || !command.type) {
      return failure('STORAGE_FAILED');
    }
    const run = tail.then(async () => {
      const cached = await commands.findDone(command.commandId);
      if (cached.data) return cached.data;
      await commands.pending(command);
      const handler = handlers[command.type];
      let result;
      try {
        result = handler ? await handler(command) : failure('STORAGE_FAILED', { field: `未知命令 ${command.type}` });
      } catch (e) {
        result = failure('STORAGE_FAILED');
        result.debug = String(e && e.message ? e.message : e);
      }
      await commands.done(command.commandId, result);
      await commands.removePending(command.commandId);
      if (onChanged) onChanged({ type: 'STATE_CHANGED', result, commandType: command.type });
      return result;
    });
    tail = run.catch(() => undefined);
    return run;
  }

  /** worker 启动 / 重启时调用：扫描未完成命令并串行重放。 */
  async function replay() {
    const list = await commands.listPending();
    for (const command of list.data || []) await execute(command);
  }

  return Object.freeze({ execute, replay });
}
