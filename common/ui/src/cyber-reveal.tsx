import { useEffect, useState } from "react";
import { useLocale } from "./i18n/locale";

/**
 * 「隐藏界面」开关（只在赛博霓虹皮肤下显示，样式见 skin-cyber.css）。
 *
 * 用途：把整棵应用树淡出，只留背景里的赛博城市，方便看背景/截图。
 * 隐藏靠 <html data-cyber-reveal="1"> 上的 CSS 一次性作用到 #root 的子树，
 * 不给每个面板单独加类；Esc 或再点一次恢复。状态不持久化：刷新即回到正常界面，
 * 免得下次打开发现界面“消失”却找不到出口。
 */
export function CyberReveal() {
  const { t } = useLocale();
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (revealed) root.dataset.cyberReveal = "1";
    else delete root.dataset.cyberReveal;
    return () => {
      delete root.dataset.cyberReveal;
    };
  }, [revealed]);

  useEffect(() => {
    if (!revealed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRevealed(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [revealed]);

  return (
    <button
      type="button"
      className="cyber-reveal"
      onClick={() => setRevealed((v) => !v)}
      title={revealed ? t("cyber.reveal.titleHide") : t("cyber.reveal.titleShow")}
      aria-pressed={revealed}
    >
      {revealed ? t("cyber.reveal.hide") : t("cyber.reveal.show")}
    </button>
  );
}
