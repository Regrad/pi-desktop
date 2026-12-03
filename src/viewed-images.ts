import { collectComfyImages } from "./comfy-images.js";

type ViewedImage = { type: "image"; data: string; mimeType: string };

export function viewedImages(name: string, value: unknown): ViewedImage[] {
  const result = value as { isError?: boolean; content?: unknown[] } | undefined;
  if (result?.isError || !Array.isArray(result?.content)) return [];
  const images = result.content.filter((part): part is ViewedImage => {
    const block = part as Partial<ViewedImage> | null;
    return block?.type === "image" && typeof block.data === "string" && Boolean(block.data.length) &&
      typeof block.mimeType === "string" && /^image\/(?:png|jpeg|gif|webp|bmp|avif)$/i.test(block.mimeType);
  });
  if (!images.length) return images;
  // A codemode result may forward both an inspection and an explicitly published
  // image. The publishing tool and its saved nested media identify the latter.
  const published = new Set(collectComfyImages([{ id: "result", name, result }]).map(block => block.data));
  return images.filter(image => !published.has(image.data));
}
