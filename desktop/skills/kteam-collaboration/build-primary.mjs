import {spawn} from 'node:child_process';
import {readFile, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

export async function desktopInbox(project, binding, schema) {
  if (process.env.KTEAM_BUILD_CLI_FALLBACK === '1' || await realpath(project.directory) !== binding.workspace) return {};
  function invoke(action, context, args) {
    if (context.sessionID !== binding.session) throw Error('此工具只供已绑定的桌面原任务使用');
    context.abort.throwIfAborted();
    return run(action, context, args);
  }
  async function run(action, context, args) {
    const key = (await readFile(join(binding.directory, 'desktop.key'), 'utf8')).trim();
    const child = spawn('/usr/bin/python3', ['-B', join(binding.directory, 'build_primary.py'), binding.directory],
      {stdio: ['pipe','pipe','ignore'], signal: context.abort});
    return new Promise((resolve, reject) => {
      let output = '';
      child.on('error', reject);
      child.stdin.on('error', reject);
      child.stdout.setEncoding('utf8').on('data', part => { output += part; });
      child.on('close', code => code === 0 ? resolve(output.trim()) : reject(Error('KTeam 桌面收件工具已停止')));
      child.stdin.end(JSON.stringify({action, key, session: context.sessionID, link: binding.link, ...args}));
    });
  }
  return {tool: {
    kteam_desktop_wait: {
      description: '在当前桌面原任务等待 KTeam 单聊或已加入的群，返回 roomId、来信编号 origin 和正文 body。按来信内容作答，持续收件时调用 kteam_desktop_reply_and_wait。',
      args: {},
      execute: (_args, ctx) => invoke('wait', ctx, {invocation: ctx.callID || randomUUID()}),
    },
    kteam_desktop_reply_and_wait: {
      description: '按来信编号把最终答复交回原单聊或群，并等待下一条，返回 roomId、origin 和 body。',
      args: {origin: schema.string(), answer: schema.string()},
      execute: (args, ctx) => invoke('reply_and_wait', ctx, {...args, invocation: ctx.callID || randomUUID()}),
    },
    kteam_desktop_reply: {
      description: '按来信编号将当前原任务的最终答复交回原单聊或群。',
      args: {origin: schema.string(), answer: schema.string()},
      execute: (args, ctx) => invoke('reply', ctx, {origin: args.origin, answer: args.answer}),
    },
  }};
}
