import { getContactPhoto } from "./store";

const AVATAR_PALETTE = [
  "#3B6FB6",
  "#2F8F6B",
  "#B46A2C",
  "#7D55A8",
  "#B54B6B",
  "#2E8B99",
  "#6B7D3B",
  "#5D6878",
] as const;

export function avatarColour(seed: string): string {
  const s = (seed || "?").trim().toLowerCase();
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return AVATAR_PALETTE[Math.abs(h) % AVATAR_PALETTE.length]!;
}

function sniffImageMime(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return "image/png";
}

const photoUrlCache = new Map<number, string | null>();
const inflight = new Map<number, Promise<string | null>>();

export function getCachedContactPhotoUrl(contactId: number): string | null | undefined {
  return photoUrlCache.get(contactId);
}

export function setContactPhotoUrl(contactId: number, bytes: Uint8Array | ArrayLike<number>): string {
  const prev = photoUrlCache.get(contactId);
  if (prev) URL.revokeObjectURL(prev);
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new Uint8Array(arr.byteLength);
  copy.set(arr);
  const blob = new Blob([copy], { type: sniffImageMime(copy) });
  const url = URL.createObjectURL(blob);
  photoUrlCache.set(contactId, url);
  return url;
}

export function clearContactPhotoUrl(contactId: number): void {
  const prev = photoUrlCache.get(contactId);
  if (prev) URL.revokeObjectURL(prev);
  photoUrlCache.set(contactId, null);
}

export function loadContactPhotoUrl(contactId: number): Promise<string | null> {
  if (photoUrlCache.has(contactId)) {
    return Promise.resolve(photoUrlCache.get(contactId) ?? null);
  }
  const existing = inflight.get(contactId);
  if (existing) return existing;
  const p = getContactPhoto(contactId)
    .then((bytes) => {
      if (!bytes || bytes.length === 0) {
        photoUrlCache.set(contactId, null);
        return null;
      }
      return setContactPhotoUrl(contactId, bytes);
    })
    .catch(() => {
      photoUrlCache.set(contactId, null);
      return null;
    })
    .finally(() => {
      inflight.delete(contactId);
    });
  inflight.set(contactId, p);
  return p;
}
