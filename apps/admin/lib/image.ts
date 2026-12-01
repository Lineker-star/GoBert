/** Redraws an image as a JPEG no larger than `maxDim` pixels and about `maxBytes`. */
export async function compress(file: File, maxDim: number, maxBytes: number): Promise<{ dataUrl: string; blob: Blob }> {
  const bitmap = await createImageBitmap(file);
  let scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  let quality = 0.82;
  let dataUrl = "";
  for (let i = 0; i < 10; i++) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff"; // transparent logos would turn black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    dataUrl = canvas.toDataURL("image/jpeg", quality);
    if (dataUrl.length * 0.75 <= maxBytes) break;
    if (quality > 0.5) quality -= 0.1;
    else scale *= 0.8;
  }
  // Not fetch("data:…"): the Content-Security-Policy blocks it.
  const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
  return { dataUrl, blob: new Blob([bytes], { type: "image/jpeg" }) };
}
