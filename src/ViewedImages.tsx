import { ChevronRight, Images } from "lucide-react";
import { useState } from "react";
import { PreviewImage } from "./ImagePreview";
import { t } from "./i18n";
import type { viewedImages } from "./viewed-images";

const russianCount = new Intl.PluralRules("ru");

export function ViewedImages({ images }: { images: ReturnType<typeof viewedImages> }) {
  const [expanded, setExpanded] = useState(true);
  const count = images.length;
  const label = count === 1 ? t("Просмотрено изображение") :
    russianCount.select(count) === "few" ? t("Просмотрено {0} изображения", count) :
    t("Просмотрено {0} изображений", count);
  return <section className="viewed-images">
    <button className="viewed-images-toggle" type="button" aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}>
      <Images size={15} aria-hidden="true" />
      <span>{label}</span>
      <ChevronRight className="viewed-images-chevron" size={13} aria-hidden="true" />
    </button>
    {expanded && <div className="viewed-images-strip">
      {images.map((image, index) => <PreviewImage key={index} className="viewed-image-thumb"
        src={`data:${image.mimeType};base64,${image.data}`} alt={t("Изображение {0}", index + 1)}
        loading="lazy" decoding="async" />)}
    </div>}
  </section>;
}
