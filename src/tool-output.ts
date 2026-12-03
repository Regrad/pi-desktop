import { t } from "./i18n";

type JsonObject = Record<string, any>;

function textFromResult(result: unknown): string {
  if (!result || typeof result !== "object") return String(result ?? "");
  const content = (result as JsonObject).content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (item?.type === "text") return String(item.text ?? "");
        if (item?.type === "image")
          return t("[Изображение: {0}]", String(item.mimeType ?? "image"));
        if (item?.type === "audio")
          return t("[Аудио: {0}]", String(item.mimeType ?? "audio"));
        if (item?.type === "resource_link")
          return t("[Ресурс: {0}]", String(item.title ?? item.name ?? item.uri ?? t("ссылка")));
        if (item?.type === "resource")
          return t("[Встроенный ресурс: {0}]", String(item.resource?.uri ?? t("данные")));
        return `[${String(item?.type ?? t("данные"))}]`;
      })
      .filter(Boolean)
      .join("\n");
  }
  return JSON.stringify(result, null, 2);
}

export function parsedToolArguments(value: unknown): JsonObject {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as JsonObject;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as JsonObject)
      : {};
  } catch {
    return { input: value };
  }
}

export function toolOutputText(result: unknown): string {
  return textFromResult(result).replace(/\r\n/g, "\n").trimEnd();
}
