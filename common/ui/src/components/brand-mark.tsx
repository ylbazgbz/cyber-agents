/**
 * 品牌标志：两套材质，按当前皮肤选一套。**形状、位置、粗细、寓意都不变**。
 *
 * - 赛博霓虹（默认皮肤）：同一份几何（水滴路径、心跳负形、两条涟漪的位置与粗细逐参数一致），换成深蓝底、
 *   青霓虹水滴、发光描边；**额外**一条电弧沿心跳线从水滴左侧穿到右侧（3.6s 一轮），
 *   走到心跳峰值时整条线闪一下、涟漪跟着亮——「闪电穿心」。源图 `brand/icon-cyber.svg`；
 *   桌面图标 / favicon / 安装包用的就是这张图（`brand/icon.svg` 同一份，`node common/scripts/brand-icons.mjs` 派生）。
 * - 其余皮肤（应用内回退）：珊瑚橙底 + 白水滴 + 心跳负形 + 落水涟漪——只在应用界面里出现，
 *   桌面图标与 favicon 不随皮肤切换、一律用 cyber 主图。
 *
 * 心跳是挖空出来的负形（mask），露出来的是背景色而不是白色，水滴才还是一整块。
 * 电弧与常亮的「血管」都被裁到水滴轮廓内（clipPath）：心跳线在原图里就是被水滴裁住的，
 * 让它跑到水滴外面就成了另一个标。
 * mask / 渐变 / 裁切的 id 每个实例唯一（同页多处出现时，共用 id 会让后一个引用前一个的 defs）。
 */
import { useId } from "react";
import { CYBER_PRODUCT_NAME_PARTS, productDisplayName, productName } from "../product-meta";
import { useSkin } from "../skin";
import type { Skin } from "../types";

const DROP = "M48 11C48 11 70 36 70 51A22 22 0 1 1 26 51C26 36 48 11 48 11Z";
const PULSE = "M17 52H31L35 43L40 63L47 29L54 60L58 49L62 52H79";

/** 图标：按当前皮肤选材质。字号由调用方给（顶栏 30px）。 */
export function BrandMark({ size = 30 }: { size?: number }) {
  const skin = useSkin();
  const label = productDisplayName(skin);
  return skin === "cyber" ? <CyberMark size={size} label={label} /> : <DropMark size={size} label={label} />;
}

/**
 * 品牌名（顶栏那一串字）。
 *
 * 赛博皮肤下拆成两段上色（Cyber 白 + Agents 青，颜色在 `skin-cyber.css`），其余皮肤就是产品名本身。
 * 不在这里写死 "CyberAgents"：显示名只在 `product-meta.ts` 定义一处（`legal.test.ts` 盯着这条）。
 */
export function BrandName({ skin }: { skin: Skin }): React.ReactElement {
  if (skin !== "cyber") return <span className="brand-name">{productName()}</span>;
  const [head, tail] = CYBER_PRODUCT_NAME_PARTS;
  return <span className="brand-name">{head}<i>{tail}</i></span>;
}

function DropMark({ size, label }: { size: number; label: string }) {
  const uid = `bm${useId().replace(/:/g, "")}`;
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" role="img" aria-label={label} focusable="false">
      <defs>
        <mask id={`${uid}m`}>
          <rect width="96" height="96" fill="#000" />
          <path d={DROP} fill="#fff" />
          <path d={PULSE} fill="none" stroke="#000" strokeWidth={7} strokeLinecap="round" strokeLinejoin="round" />
        </mask>
      </defs>
      <rect width="96" height="96" rx="22.5" fill="#F97316" />
      <rect width="96" height="96" rx="22.5" fill="#fff" mask={`url(#${uid}m)`} />
      <path d="M24 80.5A24 3.4 0 0 0 72 80.5" fill="none" stroke="#fff" strokeOpacity={.5} strokeWidth={3.2} strokeLinecap="round" />
      <path d="M35 86.6A13 2 0 0 0 61 86.6" fill="none" stroke="#fff" strokeOpacity={.3} strokeWidth={2.4} strokeLinecap="round" />
    </svg>
  );
}

function CyberMark({ size, label }: { size: number; label: string }) {
  const uid = `bc${useId().replace(/:/g, "")}`;
  const plate = `${uid}p`;
  const fill = `${uid}d`;
  const flash = `${uid}f`;
  const mask = `${uid}m`;
  const clip = `${uid}c`;
  const glow = `${uid}g`;
  return (
    <svg className="brand-mark-cyber" width={size} height={size} viewBox="0 0 96 96" role="img" aria-label={label} focusable="false">
      <defs>
        <linearGradient id={plate} x1="0" y1="0" x2=".85" y2="1">
          <stop offset="0" stopColor="#12204e" />
          <stop offset=".55" stopColor="#0a1030" />
          <stop offset="1" stopColor="#05081c" />
        </linearGradient>
        <linearGradient id={fill} x1=".15" y1="0" x2=".65" y2="1">
          <stop offset="0" stopColor="#e8ffff" />
          <stop offset=".45" stopColor="#22f0ff" />
          <stop offset="1" stopColor="#0b86c8" />
        </linearGradient>
        <radialGradient id={flash}>
          <stop offset="0" stopColor="#ffffff" stopOpacity=".95" />
          <stop offset=".45" stopColor="#22f0ff" stopOpacity=".45" />
          <stop offset="1" stopColor="#22f0ff" stopOpacity="0" />
        </radialGradient>
        <clipPath id={clip}><path d={DROP} /></clipPath>
        <mask id={mask}>
          <rect width="96" height="96" fill="#000" />
          <path d={DROP} fill="#fff" />
          <path d={PULSE} fill="none" stroke="#000" strokeWidth={7} strokeLinecap="round" strokeLinejoin="round" />
        </mask>
        <filter id={glow} x="-60%" y="-60%" width="220%" height="220%">
          <feDropShadow dx="0" dy="0" stdDeviation="2.6" floodColor="#22f0ff" floodOpacity={.85} />
        </filter>
      </defs>
      <rect width="96" height="96" rx="22.5" fill={`url(#${plate})`} />
      <rect x="1" y="1" width="94" height="94" rx="21.5" fill="none" stroke="#22f0ff" strokeOpacity={.5} strokeWidth={1.8} />
      <rect width="96" height="96" rx="22.5" fill={`url(#${fill})`} mask={`url(#${mask})`} />
      <circle className="brand-flash" cx="47" cy="46" r="34" fill={`url(#${flash})`} />
      {/* 心跳槽里的常亮「血管」+ 沿同一条路径穿过的电弧：都裁在水滴里，和原图的心跳线同界。 */}
      <g clipPath={`url(#${clip})`} filter={`url(#${glow})`} fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={PULSE} stroke="#22f0ff" strokeWidth={4.4} strokeOpacity={.3} />
        <path className="brand-bolt" d={PULSE} stroke="#7af7ff" strokeWidth={6.2} strokeOpacity={.82} />
        <path className="brand-bolt is-core" d={PULSE} stroke="#ffffff" strokeWidth={2.8} />
      </g>
      <path className="brand-ripple" d="M24 80.5A24 3.4 0 0 0 72 80.5" fill="none" stroke="#22f0ff" strokeOpacity={.5} strokeWidth={3.2} strokeLinecap="round" />
      <path className="brand-ripple is-inner" d="M35 86.6A13 2 0 0 0 61 86.6" fill="none" stroke="#ff2fa0" strokeOpacity={.42} strokeWidth={2.4} strokeLinecap="round" />
    </svg>
  );
}
