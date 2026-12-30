import { attachmentImageType } from "./message-attachments.js";
import { assetRoomPrefix } from "./mobile-offline-asset.js";
import { stageNotice, type PendingOperation } from "./mobile-receipt.js";

export function draftPhotoType(name: string) {
  const extension = /\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase();
  const type = extension && attachmentImageType(extension);
  return typeof type === "string" && type.startsWith("image/") ? type : undefined;
}

// The phone handle is different from the desktop upload ID. Database scope
// already includes both the installed host and the paired credential.
export const draftPhotoKey = (roomId: string, id: string) =>
  assetRoomPrefix(roomId) + "draft-photo:" + encodeURIComponent(id);

// Don't pass arbitrary cache strings (paths, remote URLs or originals) to Image.
export function draftPhotoUri(value: unknown) {
  return typeof value === "string" && value.length < 160 * 1024 &&
    /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined;
}

// Only a terminal receipt can retire a thumbnail. A lost cancel/send response
// keeps the preview until the receipt for that specific operation is known.
export function retiredDraftPhotos(item: Pick<PendingOperation, "method" | "input">, completed: boolean, result?: Parameters<typeof stageNotice>[0]) {
  const { method, input } = item;
  if (completed && method === "attachments.send") return input?.uploadIds ?? [];
  if (!input?.id) return [];
  if (method === "attachments.stage" && (!completed || stageNotice(result))) return [input.id];
  if (method === "attachments.cancel" && completed && result?.ok) return [input.id];
  return [];
}

// The picker can export JPEG bytes while preserving the library's HEIC name.
// Only adjust the extension when a known exported signature supports it.
export function pickedPhotoName(name: string, base64: string) {
  const type = base64.startsWith("/9j/") ? "jpg" : base64.startsWith("iVBORw0KGgo") ? "png" : undefined;
  if (!type || draftPhotoType(name) === attachmentImageType(type)) return name;
  return (name.replace(/\.[^.]+$/, "") || "image") + "." + type;
}
