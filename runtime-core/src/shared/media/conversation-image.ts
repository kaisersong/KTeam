import type { Message, MessageBlock } from '../../types.js';
import { validateToolImage } from '../../ai/runtime/tool-image-channel.js';
import { readImageMetadata } from './image.js';

type ImageBlock = Extract<MessageBlock, { type: 'image' }>;

const maxInputPixels = 64 * 1024 * 1024;
const maxImageBytes = 4 * 1024 * 1024;
const maxModelSide = 4096;

function imageBlock(body: Buffer, mediaType: string): ImageBlock {
  return { type: 'image', source: { type: 'base64', media_type: mediaType, data: body.toString('base64') } };
}

/** Produce a bounded visual input from verified bytes. The original Room file stays intact. */
export async function prepareConversationImage(body: Buffer, mediaType: string) {
  const metadata = readImageMetadata(body);
  if (!metadata || metadata.mediaType !== mediaType || metadata.width * metadata.height > maxInputPixels
    || body.length > maxImageBytes) throw Error('attachment_image_invalid');
  if (metadata.width <= maxModelSide && metadata.height <= maxModelSide) {
    const image = imageBlock(body, mediaType);
    validateToolImage(image);
    return { image, resized: false, firstFrame: false };
  }

  const { default: sharp } = await import('sharp');
  const source = sharp(body, { limitInputPixels: maxInputPixels, autoOrient: true });
  const { hasAlpha, pages = 1 } = await source.metadata();
  for (const side of [maxModelSide, 2048, 1024, 768]) {
    const resized = source.clone().resize(side, side, { fit: 'inside', withoutEnlargement: true });
    const scaled = await (hasAlpha ? resized.png() : resized.jpeg({ quality: 92, chromaSubsampling: '4:4:4' })).toBuffer();
    if (scaled.length > maxImageBytes) continue;
    const image = imageBlock(scaled, hasAlpha ? 'image/png' : 'image/jpeg');
    validateToolImage(image);
    return { image, resized: true, firstFrame: pages > 1 };
  }
  throw Error('attachment_image_invalid');
}

/** Normalize oversized images saved by older clients without mutating session history. */
export async function fitHistoricalConversationImages(messages: Message[], signal?: AbortSignal): Promise<Message[]> {
  const projected: Message[] = [];
  for (const message of messages) {
    if (!message.content.some(block => block.type === 'image')) {
      projected.push(message);
      continue;
    }
    const content: Message['content'] = [];
    for (const block of message.content) {
      signal?.throwIfAborted();
      if (block.type !== 'image') {
        content.push(block);
        continue;
      }
      const body = Buffer.from(block.source.data, 'base64');
      const metadata = readImageMetadata(body);
      if (metadata && metadata.width <= maxModelSide && metadata.height <= maxModelSide && body.length <= maxImageBytes) {
        content.push(block);
        continue;
      }
      try {
        const { image, firstFrame } = await prepareConversationImage(body, block.source.media_type);
        if (firstFrame) content.push({ type: 'text', text: '[Historical animation: first frame only.]' });
        content.push(image);
      } catch {
        content.push({ type: 'text', text: '[Historical image unavailable at a supported size.]' });
      }
      signal?.throwIfAborted();
    }
    projected.push({ ...message, content });
  }
  return projected;
}
