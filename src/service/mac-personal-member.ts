import {createHash, randomUUID} from 'node:crypto';
import {z} from 'zod';
import {KTeamError} from '../errors.js';
import {
  commandSchema, grantSchema, macPersonalCode, macPersonalErrors, macPersonalSupported, macPersonalVersion,
  type Grant, type MemberRequest, type Scope,
} from './mac-personal-contract.js';

const exchangeSchema = z.discriminatedUnion('action', [
  z.object({version: z.literal(macPersonalVersion), action: z.literal('poll'), grant: grantSchema.nullable()}).strict(),
  z.object({version: z.literal(macPersonalVersion), action: z.literal('check'), id: z.string().uuid()}).strict(),
  z.object({version: z.literal(macPersonalVersion), action: z.literal('finish'), id: z.string().uuid(),
    result: z.union([z.object({ok: z.literal(true), value: z.json()}).strict(),
      z.object({ok: z.literal(false), code: z.custom<keyof typeof macPersonalErrors>(value => typeof value === "string" && Object.hasOwn(macPersonalErrors, value))}).strict()]),
  }).strict(),
]);
type Pending = {
  request: MemberRequest;
  delivered: boolean;
  check(): Promise<void>;
  settle(error?: KTeamError, result?: unknown): void;
};
export const isMacPersonalTool = (name: unknown) => typeof name === 'string' && name.startsWith('mac_personal_');
export class MacPersonalMember {
  private grant?: Grant;
  private seen = 0;
  private pending?: Pending;
  constructor(private readonly supported = macPersonalSupported(process.platform, process.arch)) {}
  close() {
    this.grant = undefined;
    const p = this.pending;
    p?.settle(this.lost(p));
  }
  private lost(p: Pending) {
    return new KTeamError(p.delivered && p.request.command.action === 'write' ? 'mac_personal_write_unknown' : 'mac_personal_unavailable');
  }
  private current(scope: Scope) {
    const grant = this.grant;
    return Date.now() - this.seen < 5000 && grant?.scope?.roomId === scope.roomId && grant.scope.botId === scope.botId ? grant : undefined;
  }
  async exchange(raw: unknown) {
    if (!this.supported) throw new KTeamError('mac_personal_unsupported');
    const parsed = exchangeSchema.safeParse(raw);
    if (!parsed.success) throw new KTeamError('mac_personal_invalid');
    const input = parsed.data;
    if (input.action === 'poll') {
      this.grant = input.grant ?? undefined;
      this.seen = Date.now();
      const p = this.pending;
      if (!p) return {};
      if (p.request.revision !== this.grant?.revision) {p.settle(this.lost(p)); return {};}
      if (p.delivered) return {};
      await p.check();
      if (this.pending !== p || p.delivered) return {};
      p.delivered = true;
      return {request: p.request};
    }
    const p = this.pending;
    if (!p || !p.delivered || p.request.id !== input.id) throw new KTeamError('mac_personal_cancelled');
    if (input.action === 'finish' && !input.result.ok) {
      p.settle(new KTeamError(input.result.code));
      return {};
    }
    await p.check();
    if (input.action === 'finish' && input.result.ok) p.settle(undefined, input.result.value);
    return {};
  }
  tools(scope: Scope, signal: AbortSignal, guard: () => Promise<void>) {
    const grant = this.current(scope);
    if (!this.supported || !grant) return [];
    const descriptions = {
      events: '按起止时间查看本机日历事件，最多跨 31 天。',
      reminders: '查看本机未完成的提醒事项。',
      read: '按 ID 读取指定的本机事件或提醒事项，含正文、地点和版本。',
      places: '通过 Apple 地图按关键词查找地点。可将返回的地点名称或地址填入写入请求。',
      write: '创建或修改本机事件或提醒事项。提供完整标题、备注和地点（无内容填空字符串），以及事件的起止时间或提醒到期时间（无到期填 null）。修改须先读取 ID 和版本。时间使用含时区的 ISO 8601 秒级格式。每次写入均须在桌面审阅并批准。结果未知时停止写入并告知用户核对。',
    };
    const writes = new Map<string, string>();
    let unknown = false;
    return commandSchema.options.map(schema => {
      const action = schema.shape.action.value;
      return {
        permission: 'safe',
        definition: {
          name: 'mac_personal_' + action, description: descriptions[action] + ' 数据只用于当前私聊，不转发到群或共享纪要。',
          inputSchema: (() => {
            const json = z.toJSONSchema(schema) as {properties?: Record<string, unknown>; required?: string[]};
            const {action: _action, ...properties} = json.properties ?? {};
            return {...json, properties, required: (json.required ?? []).filter(name => name !== 'action')};
          })(),
        },
        execute: async (input: Record<string, unknown>) => {
          const parsed = schema.safeParse({...input, action});
          if (!parsed.success) return this.error('mac_personal_invalid');
          const command = parsed.data;
          const key = createHash('sha256').update(JSON.stringify(command)).digest('hex');
          if (action === 'write') {
            if (unknown) return this.error('mac_personal_write_unknown');
            const prior = writes.get(key);
            if (prior) return prior;
            writes.set(key, this.error('mac_personal_busy'));
          }
          let result: string;
          try {
            await guard();
            signal.throwIfAborted();
            if (this.current(scope)?.revision !== grant.revision) throw new KTeamError('mac_personal_disconnected');
            if (this.pending) throw new KTeamError('mac_personal_busy');
            const request = {id: randomUUID(), revision: grant.revision, scope, command};
            const value = await new Promise<unknown>((resolve, reject) => {
              const p: Pending = {
                request, delivered: false,
                check: async () => {
                  await guard();
                  signal.throwIfAborted();
                  if (this.pending !== p || this.current(scope)?.revision !== request.revision) throw new KTeamError('mac_personal_disconnected');
                },
                settle: (error, value) => {
                  if (this.pending !== p) return;
                  this.pending = undefined;
                  clearTimeout(timer);
                  signal.removeEventListener('abort', abort);
                  if (error) reject(error);
                  else resolve(value);
                },
              };
              const abort = () => p.settle(this.lost(p));
              const timer = setTimeout(abort, 180000);
              this.pending = p;
              signal.addEventListener('abort', abort, {once: true});
              if (signal.aborted) abort();
            });
            result = JSON.stringify({ok: true, value});
          } catch (error) {
            const code = macPersonalCode(error);
            if (code === 'mac_personal_write_unknown') unknown = true;
            result = this.error(code);
          }
          if (action === 'write') writes.set(key, result);
          return result;
        },
      };
    });
  }
  private error(code: keyof typeof macPersonalErrors) {
    return JSON.stringify({ok: false, code, message: macPersonalErrors[code]});
  }
}
