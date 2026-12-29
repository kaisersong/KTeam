import { ResponseBarrier } from "./mobile-authority.js";

const WRITE_METHODS = new Set([
  "messages.send",
  "messages.seen",
  "messages.organize",
  "notes.save",
  "tasks.review",
  "attachments.stage",
  "attachments.cancel",
  "attachments.send",
  "questions.answer",
  "approvals.decide",
  "inbox.change",
  "work.stop",
  "work.stopJob",
  "work.recover",
  "rooms.organize",
  "work.append",
  "work.stageReview",
  "artifacts.peerReview",
  "artifacts.reviewDecision",
  "routines.save",
  "routines.trial",
  "routines.pause",
  "routines.remove",
  "dailyWork.watch",
  "dailyWork.preset",
  "dailyWork.confirm",
  "dailyWork.refresh",
  "dailyWork.snooze",
  "dailyWork.replyDraft",
  "dailyWork.cardReply",
  "dailyWork.cardAttention",
  "dailyWork.cardAddress",
  "plugins.install",
  "plugins.change",
  "members.create",
  "groups.create",
]);

export function isMobileWrite(method: string) {
  return WRITE_METHODS.has(method);
}

// The socket error and close paths report the same interruption differently.
// The saved operation, not the connection banner, tracks the unresolved result.
function interruptedWrite(code: string) {
  return code === "连接中断，操作结果待核对" || code === "连接已断开，操作结果待核对";
}

export function needsMobileReceipt(code: string) {
  return interruptedWrite(code) || code === "请求超时，操作结果待核对" || code === "mobile_operation_unknown";
}

export function errorAfterMobileReconnect(previous: string) {
  return interruptedWrite(previous) || previous === "连接已断开" ? "" : previous;
}

/** Stop and approval buttons follow the latest lock, not a previous render. */
export function mobileActionDisabled(
  kind: "stop" | "approval",
  state: { locked: boolean; busy?: boolean; offline?: boolean },
) {
  if (kind === "stop") return state.locked || state.offline === true;
  return state.locked || state.busy === true || state.offline === true;
}

export class MobileWriteRefused extends Error {
  constructor(readonly sent: boolean) {
    super("撤销状态未核实，暂不能发送或确认");
  }
}

/** Lock generation advances when a lock begins. An older click cannot send after unlock. */
export class MobileWriteGate {
  locked = false;
  private arm = 0;
  lock() {
    if (this.locked) return;
    this.locked = true;
    this.arm += 1;
  }
  unlock() {
    this.locked = false;
  }
  stamp() {
    if (this.locked) throw new MobileWriteRefused(false);
    return this.arm;
  }
  ensure(stamp: number, sent: boolean) {
    if (this.locked || stamp !== this.arm) throw new MobileWriteRefused(sent);
  }
}

export type MobileWriteTransport = {
  isReady: boolean;
  connect(): Promise<void>;
  call(method: string, input: unknown): Promise<unknown>;
};

/** Reads the gate at send time. A verification connect never receives the write input. */
export async function performMobileCall(input: {
  gate: MobileWriteGate;
  barrier: ResponseBarrier;
  method: string;
  payload: unknown;
  transport: MobileWriteTransport;
  sameComputer: boolean;
}) {
  if (!input.sameComputer) throw Error("电脑已切换，请重试");
  // Audio is ephemeral but still must obey the live device lock.
  const write = isMobileWrite(input.method) || input.method === "voice.stream";
  const stamp = write ? input.gate.stamp() : 0;
  const token = input.barrier.token();
  if (write && !input.transport.isReady) {
    await input.transport.connect();
    input.gate.ensure(stamp, false);
  }
  if (write) input.gate.ensure(stamp, false);
  const result = await input.transport.call(input.method, input.payload);
  if (!input.barrier.accepts(token)) throw Error("会话已锁定");
  if (write) input.gate.ensure(stamp, true);
  return result;
}
