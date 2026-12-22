import { useEffect, useState } from "react";
import { cyberSfxEnabled, installCyberSfx, setCyberSfx } from "./cyber-sfx";
import { useLocale } from "./i18n/locale";

/**
 * 音效开关（只在赛博霓虹皮肤下显示，样式见 skin-cyber.css）。
 *
 * 与「隐藏界面」开关同一套竖排小标签，挂在右侧，避免遮住工作台控件。
 * 音效是皮肤的一部分，但「要不要响」是用户偏好——所以给一个显式出口，
 * 状态存 localStorage（见 cyber-sfx.ts），刷新后保持。
 */
export function CyberSfxToggle() {
  const { t } = useLocale();
  const [on, setOn] = useState(cyberSfxEnabled);

  // 事件委托只挂一次；非赛博皮肤下 installCyberSfx 内部会按 data-skin 自行静音。
  useEffect(() => installCyberSfx(), []);

  return (
    <button
      type="button"
      className="cyber-sfx"
      aria-pressed={on}
      title={on ? t("cyber.sfx.titleOn") : t("cyber.sfx.titleOff")}
      onClick={() => {
        const next = !on;
        setCyberSfx(next);
        setOn(next);
      }}
    >
      {on ? t("cyber.sfx.on") : t("cyber.sfx.off")}
    </button>
  );
}
