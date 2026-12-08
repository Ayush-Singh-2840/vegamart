const MAX_TARGET_BYTES = 1.5 * 1024 * 1024; // ~1.5 MB target for fast mobile uploads
const MAX_DIMENSION_PX = 1600;

function toSafeFilename(name: string, extOverride?: string): string {
  const base = (name || "image")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60) || "image";
  const rawExt = extOverride ?? (name.includes(".") ? name.split(".").pop() || "jpg" : "jpg");
  const safeExt = rawExt.toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
  return `${base}.${safeExt}`;
}

/**
 * Normalizes filename and auto-compresses large raster images in the browser
 * so high-resolution phone photos upload reliably without hitting size caps.
 */
export async function prepareImageForUpload(file: File): Promise<File> {
  const isGif = file.type === "image/gif";
  const isSmallEnough = file.size <= MAX_TARGET_BYTES;

  if (isGif || isSmallEnough || typeof document === "undefined") {
    const safeName = toSafeFilename(file.name);
    if (safeName === file.name) return file;
    return new File([file], safeName, { type: file.type || "image/jpeg" });
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Image decode failed"));
        el.src = objectUrl;
      });

      const longestSide = Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height);
      const scale = longestSide > MAX_DIMENSION_PX ? MAX_DIMENSION_PX / longestSide : 1;
      const width = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
      const height = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return new File([file], toSafeFilename(file.name), { type: file.type });
      }
      ctx.drawImage(img, 0, 0, width, height);

      const outputMime = file.type === "image/png" && file.size <= 4 * 1024 * 1024 ? "image/png" : "image/jpeg";
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, outputMime, outputMime === "image/jpeg" ? 0.85 : undefined);
      });

      if (blob && blob.size > 0 && blob.size < file.size) {
        const ext = outputMime === "image/png" ? "png" : "jpg";
        return new File([blob], toSafeFilename(file.name, ext), { type: outputMime });
      }
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    // Fall back to original file with sanitized filename
  }

  return new File([file], toSafeFilename(file.name), { type: file.type || "image/jpeg" });
}
