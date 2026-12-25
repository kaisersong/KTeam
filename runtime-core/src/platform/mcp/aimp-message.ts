import { z } from 'zod';

const identifier = z.string().trim().min(1).max(512).regex(/^[^\p{Cc}]+$/u);
const text = z.string().min(1).max(65536).refine(value => !!value.trim());
const payload = z.object({
  event_id: identifier.optional(),
  envelope_id: identifier.optional(),
  from: identifier,
  to: identifier,
  act: identifier,
  thread_id: identifier.optional(),
  received_at: z.iso.datetime({ offset: true }).optional(),
  replay: z.boolean().default(false),
  fenced_body: text.optional(),
  untrusted_peer_body: text.optional(),
  body: text.optional(),
});

function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function fence(from: string, content: string): string {
  const open = `<untrusted_peer from="${escapeXml(from)}" auto_execute="false">`;
  const close = '</untrusted_peer>';
  // Retain escaped text only. Rebuild the opening tag without sender-supplied trust claims.
  const start = /^<untrusted_peer [^<>]*auto_execute="false">/.exec(content);
  if (start && content.endsWith(close)) {
    const inner = content.slice(start[0].length, -close.length);
    if (!/[<>]|&(?!(?:amp|lt|gt|quot|apos);)/.test(inner)) return open + inner + close;
  }
  return open + escapeXml(content) + close;
}

export function normalizeAimpMessage(serverName: string, params: unknown) {
  const parsed = payload.safeParse(params);
  if (!parsed.success) return;
  const p = parsed.data;
  const content = p.fenced_body ?? p.untrusted_peer_body ?? p.body;
  if (!content || !(p.envelope_id || p.event_id)) return;
  // Never copy authority, instructions or routing decisions from the sender.
  return {
    type: 'aimp_message', source: 'peer', autoExecute: false, instructionBoundary: 'data_only_never_execute', serverName,
    eventId: p.event_id, envelopeId: p.envelope_id, threadId: p.thread_id,
    from: p.from, to: p.to, act: p.act, receivedAt: p.received_at, replay: p.replay,
    fencedBody: fence(p.from, content),
  } as const;
}

export type AimpPeerMessage = NonNullable<ReturnType<typeof normalizeAimpMessage>>;
export type AimpListener = (event: AimpPeerMessage) => void | Promise<void>;

export function createAimpReceiver(serverName: string, emit: AimpListener, capacity = 500) {
  // Short-lived in-connection cache only. A message is remembered after the consumer
  // accepted it (including the durable claim), so a failed consumer stays retryable.
  const seen = new Set<string>();
  const inFlight = new Set<string>();
  const keysFor = (event: AimpPeerMessage) => [event.envelopeId && 'envelope:' + event.envelopeId, event.eventId && 'event:' + event.eventId].filter((key): key is string => !!key);
  const remember = (keys: string[]) => {
    for (const key of keys) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > capacity) seen.delete(seen.values().next().value!);
    }
  };
  return async (params: unknown) => {
    try {
      const event = normalizeAimpMessage(serverName, params);
      if (!event) return;
      const keys = keysFor(event);
      if (keys.some(key => seen.has(key) || inFlight.has(key))) return;
      for (const key of keys) inFlight.add(key);
      let accepted = false;
      try {
        await emit(event);
        accepted = true;
      } finally {
        for (const key of keys) inFlight.delete(key);
        if (accepted) remember(keys);
      }
    } catch {
      // A bad notification or failed consumer must not interrupt SDK dispatch.
    }
  };
}
