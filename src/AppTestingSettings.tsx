import { useEffect, useState } from "react";
import type { AppTestStatus } from "../shared/app-testing";
import { t } from "./i18n";

export function AppTestingSettings() {
  const [settings, setSettings] = useState<AppTestStatus>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let current = true;
    void window.piDesktop.getAppTestStatus()
      .then(value => { if (current) setSettings(value); })
      .catch(error => { if (current) setMessage(String(error)); });
    return () => { current = false; };
  }, []);

  async function save() {
    if (!settings) return;
    setBusy(true);
    setMessage("");
    try {
      setSettings(await window.piDesktop.saveAppTestSettings({ presentMonPath: settings.presentMonPath.trim() }));
      setMessage(t("Настройки сохранены."));
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  }

  return <section className="settings-card" style={{ padding: 20, display: "grid", gap: 12 }}>
    <h1>{t("Фоновые тесты приложений")}</h1>
    <p>{t("Приложения запускаются на скрытом рабочем столе этого ПК. Для обычного окна попросите модель запустить приложение в видимом режиме.")}</p>
    {settings?.available === false && <small>{t("Помощник локального тестирования отсутствует в этой сборке.")}</small>}
    {settings && <>
      <label>{t("Путь к PresentMon.exe для замера FPS")}
        <input style={{ display: "block", width: "100%" }} value={settings.presentMonPath} disabled={busy}
          onChange={event => setSettings({ ...settings, presentMonPath: event.target.value })} />
      </label>
      <button type="button" disabled={busy} onClick={() => void save()}>{t("Сохранить")}</button>
    </>}
    {message && <small role="status">{message}</small>}
  </section>;
}
