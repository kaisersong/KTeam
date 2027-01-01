// 入口先按需加载，再决定是否下线。变更时同时更新旧数据、恢复路径和发布前实跑用例。
// 一个入口的覆盖不能用其他文件增加的用例数抵消。
export const releaseChecks = [
  ['下线', '手机旧面板及未确认操作', 'mobile-gateway.integration',
    'retired mobile panels never disclose stored results or repeat an uncertain operation'],
  ['回补', '桌面会议、消息卡片与跨端回复', 'assistant-daily.integration',
    'private meeting reminders reach the transcript and confirmed replies survive host restart'],
  ['保留', '手机 dailyWork 与桌面确认', 'assistant-daily.integration',
    'conversation drafts reach the authenticated desktop bridge and persist only after user confirmation'],
  ['兼容', '历史卡片降级为文字，旧队列不重放', 'legacy-upgrade',
    'retired cards render as text and queued legacy requests stay inert across restart'],
  ['升级', '旧版工作回顾只继承汇总', 'work-insights.integration',
    'existing summaries survive removal of a publisher without replaying its legacy delivery records'],
  ['按需加载', '冷启动、首次通话、普通 WebSocket 和 RTC', 'voice-cold.integration',
    '服务冷启动与首次普通双工通话不加载 RTC，显式协商媒体才加载'],
  ['升级', '旧审批失效与重启后的单次接续', 'durable-tool-approval-runtime.integration',
    'independent original host verifies durable expiry-inspected after restart without replaying a completed file tool or permission hook'],
  ['保留', '原图仅交给本轮指定成员', 'handoff-images.integration',
    'group handoff projects only current verified images to the assigned member for this turn'],
  ['保留', '委托失败回执关联原收件人与原线程', 'aimp-auto-reply',
    'only a verified failure delivery for the exact original wait can set failed across restart'],
  ['保留', 'MCP 凭据与原连接绑定', 'mcp-http.integration',
    '真实 MCP HTTP 调用按原连接隔离迟到回执，拒绝、会话失效和丢失写回执各自处理'],
  ['保留', '用量缺报不视为零', 'work-insights-render',
    '工作回顾读取实际汇总表，趋势图和用途表区分缺报与零命中'],
];

export function verifyReleaseChecks(files, selected, tap) {
  const passed = new Map();
  for (const line of tap.split(/\r?\n/)) {
    // Top-level TAP only. A skip or todo directive must not count as a pass.
    const title = /^ok \d+ - (.+)$/.exec(line)?.[1];
    if (title) passed.set(title, (passed.get(title) ?? 0) + 1);
  }
  const checked = [];
  for (const [policy, entry, suite, title] of releaseChecks) {
    const file = 'dist/tests/' + suite + '.test.js';
    if (!files.includes(file)) throw Error('release_suite_missing: ' + file);
    // The aggregate check already requires a complete, disjoint shard inventory.
    if (!selected.includes(file)) continue;
    if (passed.get(title) !== 1) throw Error('release_case_missing_or_ambiguous: ' + entry + ' (' + file + ')');
    checked.push([policy, entry]);
  }
  return checked;
}
