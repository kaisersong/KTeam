import {z} from 'zod';

export const macPersonalVersion = 1;
export const macPersonalSupported = (platform: string, arch: string) => platform === 'darwin' && arch === 'arm64';
export const capability = z.enum(['event', 'reminder', 'location']);
export const itemKind = z.enum(['event', 'reminder']);
export const permission = z.enum(['granted', 'denied', 'undetermined']);
export const memberScope = z.object({botId: z.string().min(1).max(256), roomId: z.string().min(1).max(256)}).strict();
export const grantSchema = z.object({
  revision: z.string().uuid(), scope: memberScope.nullable(), enabled: z.array(capability).max(3),
}).strict();
const revision = z.string().uuid().nullable();
export const controlSchema = z.discriminatedUnion('action', [
  z.object({action: z.literal('request'), capability, revision}).strict(),
  z.object({action: z.literal('disconnect'), capability, revision}).strict(),
  z.object({action: z.literal('scope'), scope: memberScope.nullable(), revision}).strict(),
]);
const instant = z.string().datetime({offset: true, precision: 0});
const id = z.string().min(1).max(1024);
const fields = {
  title: z.string().min(1).max(512),
  notes: z.string().max(16000),
  location: z.string().max(1024),
};
export const writeContent = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('event'), ...fields, start: instant, end: instant}).strict(),
  z.object({kind: z.literal('reminder'), ...fields, due: instant.nullable()}).strict(),
]);
export const commandSchema = z.discriminatedUnion('action', [
  z.object({action: z.literal('events'), start: instant, end: instant}).strict(),
  z.object({action: z.literal('reminders')}).strict(),
  z.object({action: z.literal('read'), kind: itemKind, id}).strict(),
  z.object({action: z.literal('places'), query: z.string().trim().min(1).max(256)}).strict(),
  z.object({action: z.literal('write'), id: id.optional(), expectedVersion: z.string().regex(/^[a-f0-9]{64}$/).optional(), content: writeContent}).strict(),
]);
export const reviewSchema = z.object({calendar: id, calendarId: id, id: id.nullable(), version: z.string().nullable()}).strict();
export const requestSchema = z.object({id: z.string().uuid(), revision: z.string().uuid(), scope: memberScope, command: commandSchema}).strict();
export type Capability = z.infer<typeof capability>;
export type Grant = z.infer<typeof grantSchema>;
export type Scope = z.infer<typeof memberScope>;
export type Command = z.infer<typeof commandSchema>;
export type MemberRequest = z.infer<typeof requestSchema>;
export type Review = z.infer<typeof reviewSchema> & {content: z.infer<typeof writeContent>};

export const macPersonalErrors = {
  mac_personal_unsupported: '此连接器仅支持搭载 Apple 芯片的 Mac。',
  mac_personal_unavailable: 'KTeam 的 Mac 连接器暂不可用，请打开桌面应用后重试。',
  mac_personal_denied: '系统尚未授予 KTeam 所需权限。请在系统设置 → 隐私与安全性中开启权限，再返回 KTeam 重新申请。',
  mac_personal_disconnected: 'KTeam 的连接或当前私聊的授权已失效。',
  mac_personal_busy: '已有一项 Mac 连接器操作正在处理。',
  mac_personal_cancelled: '本次操作已取消。',
  mac_personal_declined: '用户未批准本次写入。',
  mac_personal_changed: '对象或连接已变化，请重新读取后再提交。',
  mac_personal_missing: '系统中找不到该项目或可写的默认日历／提醒事项列表。',
  mac_personal_read_only: '该项目不可通过 KTeam 修改。',
  mac_personal_invalid: 'Mac 连接器请求的字段或时间范围无效。',
  mac_personal_write_unknown: '系统写入结果未知。请先核对日历或提醒事项，勿自动重试。',
} as const;
export type MacPersonalCode = keyof typeof macPersonalErrors;
export function macPersonalCode(error: unknown): MacPersonalCode {
  const code = (error as {code?: string} | null)?.code;
  return code && Object.hasOwn(macPersonalErrors, code) ? code as MacPersonalCode : 'mac_personal_unavailable';
}
