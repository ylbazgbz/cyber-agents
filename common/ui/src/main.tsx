// 必须排在所有其它 import 之前：lite 包用机器自带的系统 Edge，老版本缺几个新 API，
// 缺了会让每个请求都变成「无法连接平台服务」（见 compat.ts）。副作用导入，顺序即执行顺序。
import "./compat";
import "./fonts.css";
import { createRoot } from "react-dom/client";
import type { CSSProperties } from "react";
import "./tokens.css";
import "./skins.css";
import "./styles.css";
import "./chat.css";
import "./skin-cyber.css";
import { App, ErrorBoundary } from "./app";
import { LocaleProvider } from "./i18n/locale";
import { applySkin, cachedSkin } from "./skin";
import { CyberCity, LASER_MOUNTS } from "./cyber-city";
import { CyberReveal } from "./cyber-reveal";
import { CyberSfxToggle } from "./cyber-sfx-toggle";

// 首帧前先把上次的皮肤贴上去（服务端才是真相，随后 App 会再校验一次）。
applySkin(cachedSkin());

// `LocaleProvider` 包在最外面：语言是整棵树的输入（包括首启条款门），不依赖任何后端数据。
// 最外层再包一道：连外壳都没接住的那类崩溃（导航、弹窗、通知条、初始化阶段）也会落到
// 「这个视图出错了」面板上（带错误原文 / 日志路径 / 重试），而不是一扇全白的窗口。
createRoot(document.getElementById("root")!).render(<>
  {/* 赛博空间装饰层：只有「赛博昵虹」皮肤会显示（见 skin-cyber.css），其余皮肤 display:none。
      由远及近：星空 → 逆光 → 赛博城市 → 激光 → 地平线雾霾 → 透视地面。 */}
  <div className="cyber-space" aria-hidden="true">
    <span className="cyber-stars" />
    {/* 逆光：垫在城市后面，楼群才有剪影可读；在前景的 .cyber-haze 之上只是一层空气。 */}
    <span className="cyber-backlight" />
    <CyberCity />
    {/* 探照灯：从近景楼顶射向夜空的激光，绕楼顶基点来回扫动（只有 transform，合成器完成）。
        基座坐标由 city 生成器给出（LASER_MOUNTS），楼高改了灯也不会悬空。 */}
    <span className="cyber-lasers">
      {LASER_MOUNTS.map((mount, i) => (
        <i
          key={i}
          className={`cyber-laser lamp-${i + 1}`}
          style={{ "--x": `${mount.xPct}%`, "--lift": `${mount.liftPct}%` } as CSSProperties}
        />
      ))}
    </span>
    <span className="cyber-haze" />
    <i className="cyber-ground" />
  </div>
  {/* 只在本皮肤下出现的「隐藏界面」开关：整棵应用树淡出，只剩背景城市。 */}
  <CyberReveal />
  {/* 操作音效：随包短音效，开关状态存 localStorage（见 cyber-sfx.ts）。 */}
  <CyberSfxToggle />
  <LocaleProvider><ErrorBoundary><App /></ErrorBoundary></LocaleProvider>
</>);
