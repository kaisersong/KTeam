import { attachmentImageType } from "./message-attachments.js";

export type AssetTarget = { roomId: string; name: string; sha256?: string } & (
  { toolCallId: string } | { messageId: string; fileId: string; extension: string }
);

export type AssetPreview = {
  name: string;
  kind: "text" | "markdown" | "html" | "image" | "download" | "unsupported";
  content: string;
  sha256?: string;
  mediaType?: string;
  truncated?: boolean;
};

export const mobileDownloadExtensions = [".pdf", ".docx", ".pptx", ".xlsx"];

export type ArtifactRow = { id: string; toolCallId: string; name: string; sha256: string; bytes: number; createdAt: number };
export type AssetOptions = { preferCached?: boolean; onCached?: (value: AssetPreview) => void };

export const assetRoomPrefix = (roomId: string) => "asset:" + encodeURIComponent(roomId) + ":";
export const assetIndexKey = (roomId: string) => assetRoomPrefix(roomId) + "index";
export function assetContentKey(target: AssetTarget) {
  const prefix = assetRoomPrefix(target.roomId) + "body:";
  return "toolCallId" in target
    ? prefix + encodeURIComponent(target.toolCallId)
    : prefix + encodeURIComponent(target.messageId) + ":" + encodeURIComponent(target.fileId);
}

export function matchesAssetVersion(preview: AssetPreview | undefined, target: AssetTarget) {
  return !!preview && preview.kind !== "unsupported" &&
    (!target.sha256 || preview.sha256 === target.sha256);
}

// Reserve the image area before the first cache read. Null means the read failed.
export function messagePhotoPreview(target: AssetTarget, preview?: AssetPreview | null) {
  const mime = "extension" in target && attachmentImageType(target.extension);
  if (!mime) return { kind: "file" } as const;
  if (preview === undefined) return { kind: "loading" } as const;
  if (preview?.kind !== "image" || preview.mediaType !== mime || !preview.content || !matchesAssetVersion(preview, target)) {
    return { kind: "unavailable" } as const;
  }
  return { kind: "image", uri: "data:" + mime + ";base64," + preview.content } as const;
}

export function assetConnectionFailure(code: string) {
  return ["连接已断开", "连接已断开，操作结果待核对", "连接中断，操作结果待核对",
    "暂时无法连接电脑", "请求超时，操作结果待核对", "网络连接失败", "连接超时", "mobile_sync_busy"].includes(code);
}

export async function resolveMobileAsset(target: AssetTarget, source: {
  read: () => Promise<AssetPreview | undefined>;
  remote: () => Promise<AssetPreview>;
  write: (preview: AssetPreview) => Promise<void>;
  remove: () => Promise<void>;
  current: () => boolean;
  online: () => boolean;
}, options: AssetOptions = {}) {
  const stored = await source.read();
  const checkScope = () => { if (!source.current()) throw Error("当前无法访问此会话"); };
  checkScope();
  const cached = matchesAssetVersion(stored, target) ? stored : undefined;
  if (!source.online() || options.preferCached && cached) {
    if (cached) return { preview: cached, cached: true };
    throw Error("手机还没有保存这份文件，请连接电脑后打开");
  }
  if (cached) options.onCached?.(cached);
  try {
    const preview = await source.remote();
    checkScope();
    if (preview.kind === "unsupported") await source.remove();
    else await source.write(preview);
    checkScope();
    return { preview, cached: false };
  } catch (error) {
    if (!source.current()) throw error;
    if (assetConnectionFailure(error instanceof Error ? error.message : String(error))) {
      if (cached) return { preview: cached, cached: true };
    } else {
      await source.remove();
    }
    throw error;
  }
}

export function recentArtifactRooms<T extends { roomId: string; lastMessage?: { createdAt?: string } }>(
  rooms: readonly T[], currentRoomId: string | undefined,
) {
  return rooms.slice().sort((a, b) => Number(b.roomId === currentRoomId) - Number(a.roomId === currentRoomId) ||
    (Date.parse(b.lastMessage?.createdAt ?? "") || 0) - (Date.parse(a.lastMessage?.createdAt ?? "") || 0)).slice(0, 4);
}
