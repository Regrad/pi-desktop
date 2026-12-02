import { useEffect, useState } from "react";
import { t } from "./i18n";

export function BuiltinPromptSetting() {
  const [disabled, setDisabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"load" | "save">();

  useEffect(() => {
    let active = true;
    void window.piDesktop.getBuiltinPromptDisabled().then(value => {
      if (active) setDisabled(value);
    }).catch(() => { if (active) setError("load"); });
    return () => { active = false; };
  }, []);

  async function change(value: boolean) {
    setSaving(true);
    setError(undefined);
    try { setDisabled(await window.piDesktop.setBuiltinPromptDisabled(value)); }
    catch { setError("save"); }
    finally { setSaving(false); }
  }

  return <div className="settings-card">
    <label className="setting-row">
      <div>
        <strong id="builtin-prompt-label">{t("Отключить встроенный промпт")}</strong>
        <p id="builtin-prompt-description">{t("Ваши инструкции ниже применяются отдельно.")}</p>
        {error && <p role="alert">{t(error === "load" ? "Не удалось загрузить настройку промпта." : "Не удалось сохранить настройку промпта.")}</p>}
      </div>
      <div className="setting-row-control">
        <input type="checkbox" checked={disabled ?? false} disabled={disabled === undefined || saving}
          aria-labelledby="builtin-prompt-label" aria-describedby="builtin-prompt-description"
          onChange={event => void change(event.currentTarget.checked)} />
      </div>
    </label>
  </div>;
}
