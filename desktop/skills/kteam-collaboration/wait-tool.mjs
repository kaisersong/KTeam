// Called by the original task through its project tool interface.
import {execFile} from 'node:child_process';
import {realpath} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';

const run = promisify(execFile);
const retryable = new Set(['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'agent_timeout', 'host_closing', 'upstream_unavailable']);

export async function projectWaitTool(project, binding) {
  if (await realpath(project.directory) !== binding.workspace) return {};
  const name = 'kteam_wait_' + binding.linkId.slice(-12);
  return {tool: {
    [name]: {
      description: '在已接入的原开发任务中等待 KTeam 单聊来信。空闲时保持等待。收到来信后在当前任务处理，用原连接回复，再调用本工具等待下一条。用户停止时结束。',
      args: {},
      async execute(_args, context) {
        if (context.sessionID !== binding.sessionId) throw Error('此工具只供已绑定的原任务使用');
        const signal = context.abort;
        if (!signal || typeof signal.throwIfAborted !== 'function') throw Error('当前任务不支持取消等待');
        for (;;) {
          signal.throwIfAborted();
          let stdout;
          try {
            ({stdout} = await run(binding.executable, [binding.cliEntry, 'agent', 'listen', '--connection', binding.connectionFile,
              '--room', binding.roomId, '--wait', '10'], {cwd: binding.workspace, signal, env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, maxBuffer: 2 * 1024 * 1024}));
          } catch (error) {
            signal.throwIfAborted();
            let code;
            try { code = JSON.parse(error.stderr).code; } catch { /* no connector response */ }
            if (!retryable.has(code)) throw Error('KTeam 收件停止：' + (typeof code === 'string' && /^[A-Za-z0-9_]+$/.test(code) ? code : 'connector_unavailable'));
            await delay(2000, undefined, {signal});
            continue;
          }
          const result = JSON.parse(stdout);
          if (result.connection?.status !== 'connected' || result.connection.id !== binding.linkId ||
              result.connection.roomId !== binding.roomId || result.roomId !== binding.roomId) throw Error('KTeam 连接已变更');
          const requests = result.requests.filter(item => !item.answered);
          if (!result.paused && requests.length) {
            return JSON.stringify({roomId: binding.roomId, requests, profile: result.profile, sharedContext: result.sharedContext});
          }
          // Paused rooms and answered backlog can return before the broker wait elapses.
          if (result.paused || result.messages.length) await delay(1000, undefined, {signal});
        }
      },
    },
  }};
}
