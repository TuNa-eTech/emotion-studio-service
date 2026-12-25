import { type StoredFile, StoredFile as StoredFileSchema, Upload, UploadedPart } from "@app-hub/contracts";
import { request, sendPart } from "./api";

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Tải file lên theo từng phần. SHA-256 tính ngay trên máy này để app đối chiếu lại khi cài. */
export async function uploadFile(app: string, file: File, onProgress: (ratio: number) => void): Promise<StoredFile> {
  const sha256 = toHex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  const { fileId, partSize } = await request(Upload, "POST", `/apps/${app}/files`, {
    filename: file.name,
    contentType: file.type || "application/octet-stream",
    size: file.size,
    sha256,
  });

  const parts: UploadedPart[] = [];
  for (let offset = 0; offset < file.size; offset += partSize) {
    const path = `/apps/${app}/files/${fileId}/parts/${parts.length + 1}`;
    parts.push(await sendPart(UploadedPart, path, file.slice(offset, offset + partSize)));
    onProgress(Math.min(1, (offset + partSize) / file.size));
  }
  return request(StoredFileSchema, "POST", `/apps/${app}/files/${fileId}/complete`, { parts });
}
