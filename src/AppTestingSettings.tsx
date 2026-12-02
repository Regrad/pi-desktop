import { useEffect, useState } from "react";
import type { AppTestStatus } from "../shared/app-testing";
import { t } from "./i18n";

export function AppTestingSettings() {
  const [settings, setSettings] = useState<AppTestStatus>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function load() {
    setBusy(true);
    setMessage("");
    try { setSettings(await window.piDesktop.getAppTestStatus()); }
    catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);

  async function save() {
    if (!settings) return;
    setBusy(true);
    setMessage("");
    try {
      setSettings(await window.piDesktop.saveAppTestSettings({
        deviceId: settings.deviceId, vmName: settings.vmName.trim(), presentMonPath: settings.presentMonPath.trim(),
      }));
      setMessage(t("Настройки сохранены."));
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  }

  return <section className="settings-card" style={{ padding: 20, display: "grid", gap: 12 }}>
    <h1>{t("Фоновые тесты приложений")}</h1>
    <p>{t("Подключите Windows-помощник на отдельном ПК или в виртуальной машине и выберите его здесь.")}</p>
    {settings && <>
      <label>{t("Тестовый компьютер")}{" "}
        <select value={settings.deviceId} disabled={busy} onChange={event => setSettings({ ...settings, deviceId: event.target.value })}>
          <option value="">{t("Выберите компьютер")}</option>
          {settings.devices.map(device => <option key={device.id} value={device.id}>
            {device.name}{device.connected ? "" : ` · ${t("Не подключён")}`}
          </option>)}
        </select>
      </label>
      <label>{t("Имя локальной ВМ Hyper-V для просмотра")}
        <input style={{ display: "block", width: "100%" }} value={settings.vmName} disabled={busy}
          onChange={event => setSettings({ ...settings, vmName: event.target.value })} />
      </label>
      <label>{t("Путь к PresentMon.exe на тестовом ПК")}
        <input style={{ display: "block", width: "100%" }} value={settings.presentMonPath} disabled={busy}
          onChange={event => setSettings({ ...settings, presentMonPath: event.target.value })} />
      </label>
      <button type="button" disabled={busy} onClick={() => void save()}>{t("Сохранить")}</button>
    </>}
    <button type="button" disabled={busy} onClick={() => void load()}>{t("Обновить список компьютеров")}</button>
    {message && <small role="status">{message}</small>}
  </section>;
}
