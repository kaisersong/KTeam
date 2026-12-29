// Keep the text area editable: a paste should never silently truncate the draft.
export const MAX_CHAT_TEXT = 32_768;
export const MAX_ATTACHMENT_TEXT = 24_000;

export function messageLengthError(text: string, attachments: number) {
  const limit = attachments > 0 ? MAX_ATTACHMENT_TEXT : MAX_CHAT_TEXT;
  if (text.length <= limit) return;
  return (attachments > 0 ? "带附件的消息" : "消息") +
    `最多 ${limit} 个字符，已超出 ${text.length - limit} 个。请缩短或分段发送。`;
}
