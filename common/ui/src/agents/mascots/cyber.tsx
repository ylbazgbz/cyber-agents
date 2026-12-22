import type { MascotComponent, MascotSet } from "./types";

/**
 * 「赛博」形象集：同一批 key、另一套画法——把 classic 那些萌宠换成它们的机壳版本。
 *
 * 为什么另起一套而不是给 classic 上滤镜：classic 的可读性来自「圆脸 + 圆眼 + 表情」，
 * 那是暖色皮肤的语汇；在赛博皮肤的深空底上，奶白圆脸会变成一块发光的贴纸。
 * 皮肤换的是**画法**，不是给同一张画上色——所以这里重画一遍。
 *
 * 画法规矩（改图时不要破坏，否则 18 只又会糊成一排）：
 * - **轮廓认物种，细节认赛博**：头部外形照 classic 的物种轮廓改写成切角多边形（`oct()` / 手写 path），
 *   不允许所有形象共用一个「六角壳 + 一条横条」——那样 16px 下会互相撞脸（第一版就是这么返工的）。
 * - 眼睛一律是**面罩式光学眼**（`visor()`：两端斜切的实心横条）：赛博形象的眼睛是屏幕不是瞳孔，
 *   眨眼动画压扁时看起来像扫描线扫过。
 * - 另配少量硬件语汇：信号灯（`Beacon`）、镜筒（`Lens`）、格栅、接口缝、光缆。
 * - 只用 `currentColor`：底子什么色它就什么色，一套图适配所有族色与反白态。
 * - 24×24 视野，重心比 classic 略低；缩到 16px 仍要能分出物种。
 * - 会动的部位照样用 `part()` 包起来（动效只认类名）：眼睛=面罩、耳朵=天线/耳板、嘴=格栅、肢=光缆。
 *
 * 与 classic 的关系：key 完全同名，所以用户已经选过的「猫」在赛博皮肤下自动变成赛博猫，
 * 换回暖灰皮肤又变回萌猫——不迁移数据，也不让选择消失。
 */

const part = (name: "eye" | "ear" | "mouth" | "limb") => `mascot-part mascot-part-${name}`;

function frame(size: number, strokeWidth: number, className?: string) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true,
  };
}

const n = (value: number) => Math.round(value * 100) / 100;

/**
 * 切角矩形/椭圆：把 classic 的圆头圆脸换成八边形。
 *
 * `cut` 是切角比例（0=方，0.5=菱形）。同一个 `cut` 用在一套图标上，
 * 整排图标才有「同一台机器的零件」的家族感——但**尺寸必须按物种给**，
 * 圆脸（猫/熊猫/猪）给大 rx，长脸（兔子/企鹅）给大 ry，靠这个分物种。
 */
function oct(cx: number, cy: number, rx: number, ry: number, cut = 0.34) {
  const kx = rx * cut;
  const ky = ry * cut;
  const x0 = n(cx - rx);
  const x1 = n(cx + rx);
  const y0 = n(cy - ry);
  const y1 = n(cy + ry);
  return [
    `M${n(x0 + kx)} ${y0}`,
    `H${n(x1 - kx)}`,
    `L${x1} ${n(y0 + ky)}`,
    `V${n(y1 - ky)}`,
    `L${n(x1 - kx)} ${y1}`,
    `H${n(x0 + kx)}`,
    `L${x0} ${n(y1 - ky)}`,
    `V${n(y0 + ky)}`,
    "Z",
  ].join("");
}

/** 面罩光学眼：两端斜切的**实心**横条。宽度基本跟着头宽走，窄了就像一条划痕。 */
function visor(x: number, y: number, w: number, h = 2.5, cut = 0.9) {
  const right = n(x + w);
  const bottom = n(y + h);
  return [
    `M${n(x + cut)} ${n(y)}`,
    `H${n(right - cut)}`,
    `L${right} ${n(y + cut)}`,
    `V${n(bottom - cut)}`,
    `L${n(right - cut)} ${bottom}`,
    `H${n(x + cut)}`,
    `L${n(x)} ${n(bottom - cut)}`,
    `V${n(y + cut)}`,
    "Z",
  ].join("");
}

/** 单只光学镜筒：外环 + 实心芯，用于猫头鹰/青蛙这类「一双大眼」的物种。 */
const Lens = ({ cx, cy, r }: { cx: number; cy: number; r: number }) => (
  <>
    <circle cx={cx} cy={cy} r={r} />
    <circle cx={cx} cy={cy} r={n(r * 0.44)} fill="currentColor" stroke="none" />
  </>
);

/** 信号灯：天线/耳尖上那颗发光的节点，用来分出击与未击的区别。 */
const Beacon = ({ cx, cy, r = 1 }: { cx: number; cy: number; r?: number }) => (
  <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />
);

/** 机器人：摆正头的六角机壳 + 天线 + 侧接口 + 下颌格栅 —— 本套的默认形象。 */
export const RobotMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <path d="M12 6.2V4.1" />
      <Beacon cx={12} cy={3.7} r={1.1} />
      <path d="M5.6 11.4 3.4 10.6" />
      <path d="M18.4 11.4 20.6 10.6" />
    </g>
    <path d={oct(12, 12.4, 6.4, 6.2, 0.3)} />
    <g className={part("eye")}>
      <path d={visor(7.4, 9.9, 9.2, 2.6)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M9.3 14.6v1.7M12 15v1.9M14.7 14.6v1.7" />
    </g>
  </svg>
);

/** 猫：大三角刀片耳压在头两侧上缘 + 宽楔形头 + 斜切下巴 + 短胡须电路。 */
export const CatMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <path d="M6.6 10 5 3.4 10.8 6.6z" fill="currentColor" fillOpacity={0.16} />
    </g>
    <g className={part("ear")}>
      <path d="M17.4 10 19 3.4 13.2 6.6z" fill="currentColor" fillOpacity={0.16} />
    </g>
    <path d="M4.7 12.4 12 9.4l7.3 3v2.8L12 18.2 4.7 15.2z" />
    <g className={part("eye")}>
      <path d={visor(7.4, 12, 9.2, 2.4)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M11.1 15.7h1.8l-.9.9z" fill="currentColor" stroke="none" />
    </g>
    <path d="M4.7 13.9 2.4 13.2" />
    <path d="M19.3 13.9 21.6 13.2" />
  </svg>
);

/** 小狗：**垂到壳外的长耳板** + 向下探出的长吻（吻端进气孔）—— 长吻是它跟猫分开的那一笔。 */
export const DogMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <path d="M6.8 6.4 3.6 8v6.6l3.2-1.4z" fill="currentColor" fillOpacity={0.16} />
    </g>
    <g className={part("ear")}>
      <path d="M17.2 6.4 20.4 8v6.6l-3.2-1.4z" fill="currentColor" fillOpacity={0.16} />
    </g>
    <path d={oct(12, 10.6, 5.8, 5.2, 0.28)} />
    <g className={part("eye")}>
      <path d={visor(8.2, 9, 7.6, 2.2, 0.75)} fill="currentColor" stroke="none" />
    </g>
    {/* 长吻：比头窄、往下伸出去一大截，否则会读成一块电池 */}
    <g className={part("mouth")}>
      <path d="M10.2 14.4h3.6l-.7 4.6h-2.2z" />
      <Beacon cx={12} cy={15.6} r={0.85} />
    </g>
  </svg>
);

/** 兔子：**两根分开的斜刀片长耳**（耳尖信号灯）+ 小头 —— 两耳要分开成 V，合起来就会读成目字。 */
export const RabbitMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <path d="M9.2 11.2 6.9 4.2h3.2l1.4 6.6z" fill="currentColor" fillOpacity={0.16} />
      <Beacon cx={7.4} cy={3.6} r={0.7} />
    </g>
    <g className={part("ear")}>
      <path d="M14.8 11.2 17.1 4.2h-3.2l-1.4 6.6z" fill="currentColor" fillOpacity={0.16} />
      <Beacon cx={16.6} cy={3.6} r={0.7} />
    </g>
    <path d={oct(12, 14.6, 5.7, 4.7, 0.3)} />
    <g className={part("eye")}>
      <path d={visor(8.2, 12.7, 7.6, 2.2, 0.8)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M11.2 15.9h1.6L12 17z" fill="currentColor" stroke="none" />
    </g>
  </svg>
);

/** 熊猫：**实心圆盘耳** + 宽圆头 + 最宽的面罩 —— 耳盘必须探出头部轮廓，否则 16px 就只剩一颗豆。 */
export const PandaMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <circle cx={6.9} cy={7.2} r={2.7} fill="currentColor" stroke="none" />
      <circle cx={17.1} cy={7.2} r={2.7} fill="currentColor" stroke="none" />
    </g>
    <path d={oct(12, 13.6, 5.9, 5.6, 0.34)} />
    <g className={part("eye")}>
      <path d={visor(7.4, 11.6, 9.2, 2.8, 1.05)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M11.1 16.1c.5.8 1.3.8 1.8 0" />
    </g>
  </svg>
);

/** 狐狸：刀片尖耳 + **下颌收成锐角** —— 跟猫分开的关键就是这张尖下巴。 */
export const FoxMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <path d="M6 9.8 5.4 3.2 10.2 6.2" fill="currentColor" fillOpacity={0.16} />
    </g>
    <g className={part("ear")}>
      <path d="M18 9.8 18.6 3.2 13.8 6.2" fill="currentColor" fillOpacity={0.16} />
    </g>
    <path d="M5.2 11.8 12 9.2l6.8 2.6v2.6L12 20.4 5.2 14.4z" />
    <g className={part("eye")}>
      <path d={visor(7.7, 11.9, 8.6, 2.3)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M11.2 15.2h1.6L12 16.6z" fill="currentColor" stroke="none" />
    </g>
  </svg>
);

/** 章鱼：低穹顶壳 + **四根朝外弯的光缆** —— 跟「机身带腿」的机器人分开：穹顶是圆的、腿在壳缘以下。 */
export const OctopusMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    {/* 穹顶：上缘用弧线（八边形做不到「软体动物」），下缘平切成裙边 */}
    <path d="M5.2 14.2c-.8-4.2 2.6-7.8 6.8-7.8s7.6 3.6 6.8 7.8" />
    <path d="M5.2 14.2h13.6" />
    <g className={part("eye")}>
      <path d={visor(7.8, 10.1, 8.4, 2.3)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("limb")}>
      {/* 两根外卷、两根内卷：四根都朝外弯会变成蜘蛛 */}
      <path d="M6.2 14.2c-1 1.6-1.3 3.2-.7 4.8" />
      <Beacon cx={6.6} cy={19.6} r={0.8} />
      <path d="M17.8 14.2c1 1.6 1.3 3.2.7 4.8" />
      <Beacon cx={17.4} cy={19.6} r={0.8} />
      <path d="M9.6 14.2c-.3 1.9.5 3.4 1.9 4.3" />
      <path d="M14.4 14.2c.3 1.9-.5 3.4-1.9 4.3" />
    </g>
  </svg>
);

/** 小怪兽：尖双角 + 上宽下窄的壳 + 锯齿口器 —— 给「探索型」留一个故障体。 */
export const MonsterMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <path d="M8.6 7.4 7.4 3.4l3 1.8" fill="currentColor" fillOpacity={0.16} />
      <path d="M15.4 7.4 16.6 3.4l-3 1.8" fill="currentColor" fillOpacity={0.16} />
    </g>
    <path d="M4.9 15.4 6.2 8.2 12 6.2l5.8 2 1.3 7.2H4.9z" />
    <g className={part("eye")}>
      <path d={visor(7.4, 10.6, 9.2, 2.5)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="m9 15.4 1.4 1.2 1.4-1.2 1.4 1.2 1.4-1.2" />
    </g>
  </svg>
);

/** 小鸟：小头 + **右向大三角尖叫嘴** + 左向尾羽刀片与两根细腿，飞行类里最好认的那一个。 */
export const BirdMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <path d={oct(11.6, 12, 5.4, 5.4, 0.34)} />
    <g className={part("mouth")}>
      <path d="M16.4 11.2 21.4 12.7 16.6 14.4z" fill="currentColor" />
    </g>
    <g className={part("eye")}>
      <path d={visor(9, 9.9, 4.6, 2.1, 0.6)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("limb")}>
      <path d="M6.4 10 2.6 7.4" />
      <path d="M7 14.2 3.2 16.6" />
    </g>
    <path d="M10 17.4v2.2" />
    <path d="M13 17.4v2.2" />
  </svg>
);

/** 猫头鹰：竖长壳 + **双镜筒光学眼** + 耳簇 + 小尖喙，夜间值班那一挂。 */
export const OwlMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <path d="M7.8 6.4 6.6 3.2l3 1.4" fill="currentColor" fillOpacity={0.16} />
      <path d="M16.2 6.4 17.4 3.2l-3 1.4" fill="currentColor" fillOpacity={0.16} />
    </g>
    <path d={oct(12, 12.6, 6, 6.4, 0.3)} />
    <g className={part("eye")}>
      <Lens cx={9.5} cy={11.4} r={2.3} />
      <Lens cx={14.5} cy={11.4} r={2.3} />
    </g>
    <g className={part("mouth")}>
      <path d="M11.2 14.6h1.6l-.8 1.4z" fill="currentColor" stroke="none" />
    </g>
    <path d="M9.9 18.9v1.7" />
    <path d="M14.1 18.9v1.7" />
  </svg>
);

/** 小熊：宽厚壳 + **圆角矩形耳板** + 眉桥接缝 + 宽鼻板 —— 耳板是方的，跟熊猫的实心圆盘一眼分开。 */
export const BearMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <rect x={4.5} y={6} width={3.2} height={4} rx={1} fill="currentColor" stroke="none" />
      <rect x={16.3} y={6} width={3.2} height={4} rx={1} fill="currentColor" stroke="none" />
    </g>
    <path d={oct(12, 13.4, 6.6, 5.8, 0.44)} />
    <path d="M8.3 9.4c2.2-.9 5.2-.9 7.4 0" />
    <g className={part("eye")}>
      <path d={visor(7.2, 10.9, 9.6, 2.5)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M9.4 14.9h5.2l-.8 2.7h-3.6z" />
      <circle cx={11} cy={16.2} r={0.6} fill="currentColor" stroke="none" />
      <circle cx={13} cy={16.2} r={0.6} fill="currentColor" stroke="none" />
    </g>
  </svg>
);

/** 企鹅：直立蛋形壳 + 高位面罩 + **白肚子的轮廓与格栅** + 两片长鳍 + 雪橇脚。 */
export const PenguinMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <path d={oct(12, 12, 5.6, 7.6, 0.46)} />
    <g className={part("eye")}>
      <path d={visor(8.8, 7.6, 6.4, 2.4, 0.7)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M10.9 10.7h2.2L12 12.4z" fill="currentColor" stroke="none" />
    </g>
    {/* 白肚子：一块带轮廓的内胆（不是两条悬空横线，那会读成包装盒） */}
    <path d="M9 13.4h6l-.7 5.6h-4.6z" />
    <path d="M9.5 15.6h5" />
    <g className={part("limb")}>
      <path d="M6.2 10.2 4.4 14.8" />
      <path d="M17.8 10.2 19.6 14.8" />
    </g>
    <path d="M9.2 20.4h2.2" />
    <path d="M12.6 20.4h2.2" />
  </svg>
);

/** 青蛙：宽扁壳 + **壳顶两颗大镜筒** + 横贯全宽的大嘴 + 折叠后腿 —— 蹲姿是它第二好认的轮廓。 */
export const FrogMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("eye")}>
      <Lens cx={8.2} cy={8.4} r={2.3} />
      <Lens cx={15.8} cy={8.4} r={2.3} />
    </g>
    <path d={oct(12, 14.4, 7.4, 4.6, 0.32)} />
    <g className={part("mouth")}>
      <path d="M6.6 15c3.4 1.5 7.4 1.5 10.8 0" />
    </g>
    <g className={part("limb")}>
      <path d="M4.9 16.6 3.5 19.8h3.2" />
      <path d="M19.1 16.6 20.5 19.8h-3.2" />
    </g>
  </svg>
);

/** 小鱼：鱼雷壳 + **实心三角尾鳍** + 背鳍刀片 + 胸鳍，靠尾巴认出是鱼（细线条在 16px 会消失）。 */
export const FishMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <path d={oct(13, 12, 6.4, 4.2, 0.22)} />
    <g className={part("limb")}>
      <path d="M7.2 12 3.4 8.8v6.4z" fill="currentColor" fillOpacity={0.3} />
      <path d="M11.6 8.2 13.6 5.4 15.8 8" fill="currentColor" fillOpacity={0.3} />
      <path d="M12.4 13.9 10.6 16.6" />
    </g>
    <g className={part("eye")}>
      <path d={visor(15.3, 10.6, 3.6, 2.2, 0.6)} fill="currentColor" stroke="none" />
    </g>
    <path d="M11.6 10.2c-.7 1.4-.7 3.2 0 4.6" />
  </svg>
);

/** 小猪：圆壳 + 大三角耳 + **圆吻盘**（两个进气孔）—— 吻盘是它唯一认得出的部位。 */
export const PigMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <path d="M8.2 8.4 5.8 4.2l3.8 1.6" fill="currentColor" fillOpacity={0.16} />
      <path d="M15.8 8.4 18.2 4.2l-3.8 1.6" fill="currentColor" fillOpacity={0.16} />
    </g>
    <path d={oct(12, 12.4, 6.2, 5.8, 0.38)} />
    <g className={part("eye")}>
      <path d={visor(7.9, 10.6, 8.2, 2.3)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <ellipse cx={12} cy={15.2} rx={2.7} ry={1.9} />
      <circle cx={11.1} cy={15.2} r={0.55} fill="currentColor" stroke="none" />
      <circle cx={12.9} cy={15.2} r={0.55} fill="currentColor" stroke="none" />
    </g>
  </svg>
);

/** 老虎：宽壳 + 实心耳盘 + **额头三道接口纹**与两颊散热缝，靠这几笔跟猫分开。 */
export const TigerMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <g className={part("ear")}>
      <circle cx={7} cy={7.8} r={2} fill="currentColor" fillOpacity={0.3} />
      <circle cx={17} cy={7.8} r={2} fill="currentColor" fillOpacity={0.3} />
    </g>
    <path d={oct(12, 12.6, 6.4, 5.8, 0.34)} />
    <g className={part("eye")}>
      <path d={visor(7.7, 10.9, 8.6, 2.4)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M10.9 14.8h2.2L12 16.2z" fill="currentColor" stroke="none" />
    </g>
    <path d="M12 8.4v1.6" />
    <path d="M9.8 8.9 9.4 10.4" />
    <path d="M14.2 8.9 14.6 10.4" />
    <path d="M6.6 13.2h1.4" />
    <path d="M17.4 13.2h-1.4" />
  </svg>
);

/** 幽灵：全息投影体 —— 圆肩 + **扫描线锯齿下摆**（不是 classic 的波浪），说明它只"半存在"。 */
export const GhostMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <path d="M12 3.6c3.6 0 6.6 3 6.6 6.8v8.2l-1.65-1.4-1.65 1.4-1.65-1.4L12 18.6l-1.65-1.4-1.65 1.4-1.65-1.4L5.4 18.6V10.4c0-3.8 3-6.8 6.6-6.8z" />
    <g className={part("eye")}>
      <path d={visor(7.7, 10, 8.6, 2.6, 0.9)} fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M10.7 14.4c.8.8 1.8.8 2.6 0" />
    </g>
    <path d="M6.8 4.8 3.9 3.6" opacity={0.5} />
    <path d="M17.2 4.8 20.1 3.6" opacity={0.5} />
  </svg>
);

/** 外星人：竖长壳 + **两片大号实心斜置光学镜** + 颏下接口 —— 最好认的「非地球生物」。 */
export const AlienMascot: MascotComponent = ({ size = 24, strokeWidth = 1.7, className }) => (
  <svg {...frame(size, strokeWidth, className)}>
    <path d={oct(12, 11.8, 5.8, 7.6, 0.24)} />
    <g className={part("eye")}>
      <path d="M8.2 8.4 11.4 10.2 10.4 14 7.4 12z" fill="currentColor" stroke="none" />
      <path d="M15.8 8.4 12.6 10.2 13.6 14 16.6 12z" fill="currentColor" stroke="none" />
    </g>
    <g className={part("mouth")}>
      <path d="M10.9 16.2h2.2" />
    </g>
    <path d="M5.2 6.6 2.8 5.2" />
    <path d="M18.8 6.6 21.2 5.2" />
  </svg>
);

/**
 * 顺序与 classic 一致：换皮肤时图标不会跳位，用户的手感才连得上。
 */
const ITEMS: ReadonlyArray<{ key: string; Mascot: MascotComponent }> = [
  { key: "robot", Mascot: RobotMascot },
  { key: "cat", Mascot: CatMascot },
  { key: "dog", Mascot: DogMascot },
  { key: "rabbit", Mascot: RabbitMascot },
  { key: "panda", Mascot: PandaMascot },
  { key: "fox", Mascot: FoxMascot },
  { key: "octopus", Mascot: OctopusMascot },
  { key: "monster", Mascot: MonsterMascot },
  { key: "bird", Mascot: BirdMascot },
  { key: "owl", Mascot: OwlMascot },
  { key: "bear", Mascot: BearMascot },
  { key: "penguin", Mascot: PenguinMascot },
  { key: "frog", Mascot: FrogMascot },
  { key: "fish", Mascot: FishMascot },
  { key: "pig", Mascot: PigMascot },
  { key: "tiger", Mascot: TigerMascot },
  { key: "ghost", Mascot: GhostMascot },
  { key: "alien", Mascot: AlienMascot },
];

/** 「赛博」形象集：只在 `data-skin="cyber"` 下生效（绑定关系写在 `shape.tsx` 的 `mascotSet()`）。 */
export const CYBER_MASCOTS: MascotSet = {
  id: "cyber",
  skin: "cyber",
  items: ITEMS,
  fallback: RobotMascot,
};
