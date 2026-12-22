/**
 * 赛博城市天际线（地平线远景）：确定性程序生成的内联 SVG，静态绘制、无动画。
 *
 * 为什么生成而不是手画：真实城市要「高低错落 + 窗光/霓虹随机散布」，手写 SVG
 * 上百个矩形既难维护，也容易一眼看出重复。这里用固定种子，保证每次构建、每台
 * 机器上都是同一座城（截图可以回归比对）。
 *
 * 三层远近画在同一个 viewBox（1920×340，底线 y=340 就是地平线）：
 *   远：低对比的蓝紫剪影，只有轮廓与天线（用颜色/透明度表现雾化，不用 blur 滤镜）；
 *   中：深蓝楼体 + 稀疏窗列 + 霓虹短条；
 *   近：近黑楼体 + 稀疏窗列 + 霓虹竖牌 + 屋顶航标灯（红点）+ 退台塔楼。
 * 三层都给得比真实亮度低、楼比真实高度矮：这是「遥远」的城市，画面下半要给地面网格留空。
 * 底色、光污染与地平线辉光由 skin-cyber.css 的 .cyber-backlight / .cyber-haze 提供。
 *
 * 性能纪律：窗光按「整列」用 SVG <pattern> 填，不逐窗铺矩形（2332 → 数百节点）；
 * 楼群不挂 filter: blur（实测掉 9 fps），远近靠颜色与透明度。这一层不进动画循环。
 */

const VIEW_W = 1920;
const VIEW_H = 340;
const BASE_Y = VIEW_H;

type Layer = {
  /** 唯一的元素/pattern id 前缀，避免与页面其它 SVG 撞名。 */
  id: string;
  seed: number;
  body: string;
  opacity: number;
  hMin: number;
  hMax: number;
  wMin: number;
  wMax: number;
  /** 窗列的宽度与行距（SVG 坐标）；0 表示这层没有窗光。 */
  winW: number;
  winRow: number;
  windowPalette: string[];
  /** 单列窗户的点亮密度：一列里亮格的比例。 */
  windowDensity: number;
  /** 楼间留缝隙的概率与最大宽度（SVG 坐标）；近景留得宽，远景只留窄缝。 */
  gapChance: number;
  gapMax: number;
  neonChance: number;
  neonPalette: string[];
  antennaChance: number;
  beaconChance: number;
  tierChance: number;
};

const LAYERS: Layer[] = [
  {
    id: "cfar",
    seed: 0x5eed01,
    body: "#1b2557",
    opacity: 0.34,
    hMin: 58,
    hMax: 156,
    wMin: 28,
    wMax: 66,
    winW: 0,
    winRow: 0,
    windowPalette: [],
    windowDensity: 0,
    gapChance: 0.86,
    gapMax: 40,
    neonChance: 0,
    neonPalette: [],
    antennaChance: 0.28,
    beaconChance: 0.08,
    tierChance: 0.1,
  },
  {
    id: "cmid",
    seed: 0x5eed02,
    body: "#070b26",
    opacity: 0.62,
    hMin: 52,
    hMax: 172,
    wMin: 34,
    wMax: 96,
    winW: 2.4,
    winRow: 12,
    windowPalette: ["#8fe9ff", "#c0a6ff", "#ffd39a"],
    windowDensity: 0.07,
    gapChance: 0.82,
    gapMax: 62,
    neonChance: 0.08,
    neonPalette: ["#ff2fa0", "#9b6bff"],
    antennaChance: 0.4,
    beaconChance: 0.26,
    tierChance: 0.2,
  },
  {
    id: "cnear",
    seed: 0x5eed03,
    body: "#02040f",
    opacity: 0.8,
    hMin: 76,
    hMax: 196,
    wMin: 58,
    wMax: 152,
    winW: 3,
    winRow: 13,
    windowPalette: ["#9ff3ff", "#ffd39a", "#ff7ad0", "#c0a6ff"],
    windowDensity: 0.1,
    gapChance: 0.72,
    gapMax: 96,
    neonChance: 0.22,
    neonPalette: ["#ff2fa0", "#22f0ff"],
    antennaChance: 0.42,
    beaconChance: 0.3,
    tierChance: 0.2,
  },
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const n = (v: number) => Number(v.toFixed(1));

/** 每层每种窗色一条 pattern：一亮一暗的横向条纹，填进窗列就是「一排排窗户」。 */
function windowPatterns(layer: Layer): string {
  if (!layer.winW || !layer.winRow) return "";
  const litH = layer.winRow * 0.26;
  return layer.windowPalette
    .map((color, i) => {
      const pid = `${layer.id}-win${i}`;
      return (
        `<pattern id="${pid}" width="${layer.winW + 2.2}" height="${layer.winRow}" patternUnits="userSpaceOnUse">` +
        `<rect width="${layer.winW}" height="${n(litH)}" fill="${color}"/>` +
        `</pattern>`
      );
    })
    .join("");
}

/** 近景楼顶（viewBox 坐标），只给射灯定位用：光柱必须从真实楼体上射出。 */
const NEAR_TOPS: Array<{ x: number; top: number }> = [];

function skylineLayer(layer: Layer, collectTops?: Array<{ x: number; top: number }>): string {
  const rnd = mulberry32(layer.seed);
  const out: string[] = [];
  let x = -80;

  // 楼体高度用一个缓慢起伏的包络（0.45~1），否则纯随机会像随机条形码而不是城市。
  const span = layer.hMax - layer.hMin;
  let i = 0;

  while (x < VIEW_W + 80) {
    const w = Math.round(layer.wMin + rnd() * (layer.wMax - layer.wMin));
    const envelope = 0.42 + 0.58 * Math.sin(i * 1.55 + (layer.seed % 7)) ** 2;
    // 每隔几栋楼拔一座“地标塔”：比其他楼高出一截，天际线才有起伏与重心。
    const hero = layer.id === "cnear" && rnd() < 0.2;
    const rawH = layer.hMin + span * envelope * (0.55 + rnd() * 0.45);
    const h = Math.round(Math.min(layer.hMax, hero ? rawH * 1.25 + 40 : rawH));
    const top = BASE_Y - h;
    // 记下楼顶中心（主体顶边中点）：射灯射向夜空时，基座就落在这一排点上。
    collectTops?.push({ x: x + w / 2, top });

    // 主体
    out.push(`<rect x="${n(x)}" y="${top}" width="${w}" height="${h}" fill="${layer.body}"/>`);
    // 楼顶轮廓光：背上是地平线逆光，楼顶边沿捕到一线冷光，城市才不是一张黑剪纸。
    out.push(`<rect x="${n(x)}" y="${top}" width="${w}" height="1.2" fill="rgba(150,235,255,0.32)"/>`);

    // 地标塔：顶端一根尖顶桅杆 + 航标灯，远看就是城市天际线的识别点。
    if (hero) {
      const sx = Math.round(x + w / 2);
      const sh = Math.round(24 + rnd() * 34);
      out.push(`<rect x="${sx}" y="${top - sh}" width="2" height="${sh}" fill="${layer.body}"/>`);
      out.push(
        `<circle cx="${sx + 1}" cy="${top - sh}" r="7" fill="#ff3b7a" opacity="0.16"/>` +
          `<circle cx="${sx + 1}" cy="${top - sh}" r="2.4" fill="#ff5c8a" opacity="0.95"/>`,
      );
    }

    // 退台：高楼顶端再叠一级更窄的楼体，轮廓像真实塔楼而不是平板。
    if (h > layer.hMin + span * 0.35 && rnd() < layer.tierChance) {
      const tw = Math.max(10, Math.round(w * (0.38 + rnd() * 0.24)));
      const th = Math.round(h * (0.1 + rnd() * 0.16));
      const tx = Math.round(x + (w - tw) / 2);
      out.push(`<rect x="${tx}" y="${BASE_Y - h - th}" width="${tw}" height="${th}" fill="${layer.body}"/>`);
    }

    // 窗光：真实高楼是「某些窗列整列亮」，所以按列填 pattern，列与列之间留暗墙。
    if (layer.winW > 0) {
      const step = layer.winW + 4.5;
      for (let wx = x + 5; wx < x + w - 5 - layer.winW; wx += step) {
        // 一栋楼里亮窗列的比例随机，避免整栋均匀发亮像灯板。
        if (rnd() > layer.windowDensity) continue;
        const idx = Math.floor(rnd() * layer.windowPalette.length);
        const alpha = n(0.3 + rnd() * 0.42);
        out.push(
          `<rect x="${n(wx)}" y="${n(top + 7)}" width="${layer.winW}" height="${n(h - 14)}" fill="url(#${layer.id}-win${idx})" opacity="${alpha}"/>`,
        );
      }
    }

    // 霓虹：楼体上一条横向灯带（外圈微光 + 实芯），像立面招牌/广告屏。
    if (layer.neonChance > 0 && rnd() < layer.neonChance) {
      const color = layer.neonPalette[Math.floor(rnd() * layer.neonPalette.length)]!;
      const stripeW = Math.round(w * (0.42 + rnd() * 0.42));
      const stripeX = Math.round(x + (w - stripeW) / 2);
      const stripeY = Math.round(top + h * (0.18 + rnd() * 0.52));
      out.push(
        `<rect x="${stripeX - 4}" y="${stripeY - 4}" width="${stripeW + 8}" height="10" fill="${color}" opacity="0.15"/>` +
          `<rect x="${stripeX}" y="${stripeY}" width="${stripeW}" height="2.4" fill="${color}" opacity="0.88"/>`,
      );
    }

    // 竖向霓虹牌（近景）：窄而长的一块亮面，是赛博城市最好认的特征。
    if (layer.id === "cnear" && rnd() < 0.38) {
      const color = layer.neonPalette[Math.floor(rnd() * layer.neonPalette.length)]!;
      const signH = Math.round(16 + rnd() * 44);
      const signY = Math.round(top + h * (0.12 + rnd() * 0.4));
      const signX = Math.round(x + 6 + rnd() * Math.max(1, w - 16));
      out.push(
        `<rect x="${signX - 3}" y="${signY - 3}" width="9" height="${signH + 6}" fill="${color}" opacity="0.13"/>` +
          `<rect x="${signX}" y="${signY}" width="3" height="${signH}" fill="${color}" opacity="0.8"/>`,
      );
    }

    // 天线：细桅杆 + 顶端航标灯（红点），这是「赛博城市」最容易被认出的细节。
    if (rnd() < layer.antennaChance) {
      const ax = Math.round(x + w * (0.18 + rnd() * 0.6));
      const ah = Math.round(14 + rnd() * 34);
      out.push(`<rect x="${ax}" y="${top - ah}" width="1.6" height="${ah}" fill="${layer.body}"/>`);
      if (rnd() < layer.beaconChance) {
        out.push(
          `<circle cx="${n(ax + 0.8)}" cy="${top - ah}" r="6" fill="#ff3b7a" opacity="0.14"/>` +
            `<circle cx="${n(ax + 0.8)}" cy="${top - ah}" r="2.1" fill="#ff5c8a" opacity="0.9"/>`,
        );
      }
    }

    // 楼间留缝隙：楼与楼之间露出天空，天际线才有剪影轮廓；
    // 全贴在一起就是一道带亮点的墙。近景留得更宽，远景只留窄缝。
    x += w + (rnd() < layer.gapChance ? Math.round(10 + rnd() * layer.gapMax) : 0);
    i += 1;
  }

  return `<g id="${layer.id}" opacity="${layer.opacity}">${out.join("")}</g>`;
}

/** 全息屏：横向扫描线填充，比实色亮面更像一块发光的投影而不是一片油漆。 */
const HOLO_PATTERNS =
  `<pattern id="cnear-holo-cyan" width="1" height="7" patternUnits="userSpaceOnUse"><rect width="1" height="4.4" fill="#22f0ff"/></pattern>` +
  `<pattern id="cnear-holo-pink" width="1" height="7" patternUnits="userSpaceOnUse"><rect width="1" height="4.4" fill="#ff2fa0"/></pattern>`;

/** 巨型塔（右）：三段收窄 + 层间光环 + 尖桅 / 航标灯，是天际线里“未来城市”的标识物。
 * 用户明确要求右塔保持这个造型，左塔另做。 */
function megaTower(x: number, w: number, h: number, accent: string): string {
  const out: string[] = [];
  const body = "#01030c";
  const tiers: Array<[number, number]> = [
    [1, 0.5],
    [0.76, 0.25],
    [0.5, 0.17],
    [0.26, 0.08],
  ];
  let y = BASE_Y;
  for (const [tw, th] of tiers) {
    const cw = Math.round(w * tw);
    const ch = Math.round(h * th);
    y -= ch;
    const cx = Math.round(x + (w - cw) / 2);
    out.push(`<rect x="${cx}" y="${y}" width="${cw}" height="${ch}" fill="${body}"/>`);
    // 退台处的环形灯带：每个收窄点都有一圈，越往上越亮。
    out.push(`<rect x="${cx}" y="${y}" width="${cw}" height="1.5" fill="${accent}" opacity="0.5"/>`);
    out.push(`<rect x="${cx - 6}" y="${y - 3}" width="${cw + 12}" height="8" fill="${accent}" opacity="0.07"/>`);
  }
  // 中轴霓虹脊
  out.push(`<rect x="${Math.round(x + w / 2) - 1}" y="${Math.round(BASE_Y - h * 0.96)}" width="2" height="${Math.round(h * 0.96)}" fill="${accent}" opacity="0.22"/>`);
  // 尖桅 + 航标灯
  const sx = Math.round(x + w / 2);
  out.push(`<rect x="${sx}" y="${y - 44}" width="2" height="44" fill="${body}"/>`);
  out.push(
    `<circle cx="${sx + 1}" cy="${y - 44}" r="10" fill="#ff3b7a" opacity="0.15"/>` +
      `<circle cx="${sx + 1}" cy="${y - 44}" r="2.6" fill="#ff6b93" opacity="0.95"/>`,
  );
  // 腰部的全息广告带：一横一竖两块屏，尺度大才像地标。
  const hw = Math.round(w * 0.52);
  const hx = Math.round(x + (w - hw) / 2);
  const hy = Math.round(BASE_Y - h * 0.42);
  out.push(
    `<rect x="${hx - 5}" y="${hy - 5}" width="${hw + 10}" height="${Math.round(h * 0.14) + 10}" fill="${accent}" opacity="0.08"/>` +
      `<rect x="${hx}" y="${hy}" width="${hw}" height="${Math.round(h * 0.14)}" fill="url(#${accent === "#22f0ff" ? "cnear-holo-cyan" : "cnear-holo-pink"})" opacity="0.5"/>`,
  );
  return out.join("");
}

/** 巨型塔（左）：哈利法塔。
 * 用户点名要这个。认得出的不是「一级级台阶」，而是四段比例：
 *   下部六成是一条近乎垂直的塔身（左右各只内收 0.17w，约 3°）；
 *   顶部一成是六道很浅的退台（每级只内收 4~6px，远看是斜肩上的小坎）；
 *   冠部一成不到，之后接一根占全高近三成的细针尖。
 * 前几版都错在收分起点：从基座就一路收窄，读成锥形 / 圣诞树 / 佛塔，
 * 而哈利法塔的塔身直到六成高才明显收分。
 * 层感来自塔身两道竖向翼线 + 中轴光脊 + 顶部退台的窄檐，不在浑身上下打横线。 */
function megaBurjTower(x: number, w: number, h: number, accent: string): string {
  const out: string[] = [];
  const body = "#01030c";
  const cx = x + w / 2;
  // ① 塔身：近乎垂直的梯形，到六成高才收。
  const shaftTop = BASE_Y - Math.round(h * 0.6);
  const halfTop = Math.round(w * 0.33);
  out.push(
    `<polygon points="${x},${BASE_Y} ${x + w},${BASE_Y} ${Math.round(cx + halfTop)},${shaftTop} ${Math.round(cx - halfTop)},${shaftTop}" fill="${body}"/>`,
  );
  // ② 顶部浅退台：六级，每级内收量都很小且逐级递减，最后收成塔尖的基部。
  const sets: Array<[number, number]> = [
    [0.58, 0.02],
    [0.5, 0.019],
    [0.42, 0.018],
    [0.34, 0.017],
    [0.26, 0.016],
    [0.19, 0.015],
  ];
  let y = shaftTop;
  for (const [wf, hf] of sets) {
    const sw = Math.round(w * wf);
    const sh = Math.max(2, Math.round(h * hf));
    y -= sh;
    const sl = Math.round(cx - sw / 2);
    out.push(`<rect x="${sl}" y="${y}" width="${sw}" height="${sh + 1}" fill="${body}"/>`);
    out.push(`<rect x="${sl}" y="${y}" width="${sw}" height="1.1" fill="${accent}" opacity="0.26"/>`);
  }
  // ③ 冠部 + 长针尖（针尖占全高近三成——真实比例 24%~30%）
  const crownW = Math.max(6, Math.round(w * 0.14));
  const crownY = y - 3;
  out.push(`<rect x="${Math.round(cx - crownW / 2)}" y="${crownY}" width="${crownW}" height="4" fill="${body}"/>`);
  const tipY = crownY - Math.round(h * 0.28);
  out.push(
    `<polygon points="${Math.round(cx - 2)},${crownY} ${Math.round(cx + 2)},${crownY} ${Math.round(cx + 1)},${tipY}" fill="${body}"/>`,
  );
  // ④ 竖向照明：塔身两道翼线 + 中轴光脊（塔尖一段亮、塔身一段暗）
  for (const sign of [-1, 1]) {
    const lx = Math.round(cx + sign * w * 0.28);
    out.push(`<rect x="${lx}" y="${BASE_Y - Math.round(h * 0.52)}" width="1.5" height="${Math.round(h * 0.5)}" fill="${accent}" opacity="0.16"/>`);
  }
  out.push(`<rect x="${Math.round(cx)}" y="${tipY + 2}" width="1.2" height="${crownY - tipY}" fill="${accent}" opacity="0.32"/>`);
  out.push(`<rect x="${Math.round(cx)}" y="${crownY}" width="1.2" height="${BASE_Y - crownY - 6}" fill="${accent}" opacity="0.1"/>`);
  // ⑤ 航标灯：针尖一颗 + 腰上一颗
  out.push(
    `<circle cx="${Math.round(cx + 1)}" cy="${tipY}" r="5" fill="#ff3b7a" opacity="0.16"/>` +
      `<circle cx="${Math.round(cx + 1)}" cy="${tipY}" r="1.8" fill="#ff6b93" opacity="0.95"/>`,
  );
  const bY = BASE_Y - Math.round(h * 0.5);
  out.push(
    `<circle cx="${Math.round(cx - w * 0.22)}" cy="${bY}" r="4" fill="#ff3b7a" opacity="0.13"/>` +
      `<circle cx="${Math.round(cx - w * 0.22)}" cy="${bY}" r="1.5" fill="#ff5c8a" opacity="0.8"/>`,
  );
  // ⑥ 全息横屏：挂在塔身下部
  const bw = Math.round(w * 0.62);
  const bx = Math.round(cx - bw / 2);
  const by = Math.round(BASE_Y - h * 0.12);
  out.push(
    `<rect x="${bx - 5}" y="${by - 5}" width="${bw + 10}" height="20" fill="${accent}" opacity="0.08"/>` +
      `<rect x="${bx}" y="${by}" width="${bw}" height="10" fill="url(#${accent === "#22f0ff" ? "cnear-holo-cyan" : "cnear-holo-pink"})" opacity="0.5"/>`,
  );
  return out.join("");
}

const MEGA =
  `<g id="mega" opacity="0.9">` +
  megaBurjTower(712, 70, 330, "#22f0ff") +
  megaTower(1082, 102, 248, "#ff2fa0") +
  `</g>`;

/** 飞行光轨：天际线上方的横向拖影，静态，但一有就像有车流在头顶穿行。 */
const TRAILS = (() => {
  const rnd = mulberry32(0x5eedaa);
  const out: string[] = [];
  const colors = ["#bff6ff", "#ffb3e2", "#22f0ff", "#ffd39a"];
  for (let i = 0; i < 5; i += 1) {
    const y = Math.round(26 + rnd() * 150);
    const x = Math.round(rnd() * (VIEW_W - 90));
    const w = Math.round(18 + rnd() * 58);
    const color = colors[Math.floor(rnd() * colors.length)]!;
    const op = n(0.14 + rnd() * 0.22);
    out.push(
      `<rect x="${x}" y="${y}" width="${w}" height="1.3" fill="${color}" opacity="${op}"/>` +
        `<rect x="${x + w - 4}" y="${y - 1}" width="4" height="3.3" fill="${color}" opacity="${n(op + 0.35)}"/>`,
    );
  }
  return `<g id="trails">${out.join("")}</g>`;
})();

/** 一次生成，所有实例共用（城市是常量，不该随渲染次数重新抽样）。 */
const PATTERNS = `<defs>${LAYERS.map(windowPatterns).join("")}${HOLO_PATTERNS}</defs>`;
const SKYLINE =
  LAYERS.map((layer) => skylineLayer(layer, layer.id === "cnear" ? NEAR_TOPS : undefined)).join("") + MEGA + TRAILS;

/** 射灯基座（相对城市框的百分比）：x 是楼顶中心，lift 是楼顶高出地平线多少。 */
export type LaserMount = { xPct: number; liftPct: number };

/**
 * 四束射灯的基座：天际线（去掉两端被遮罩淡出的 6%）均分四段，每段取最高那栋楼，
 * 光柱就从它的楼顶射向夜空。坐标写死会与生成器脱钩：楼高一变，灯就悬在半空。
 */
export const LASER_MOUNTS: LaserMount[] = (() => {
  const LO = 0.06;
  const HI = 0.94;
  const picks: Array<{ x: number; top: number } | null> = [null, null, null, null];
  for (const t of NEAR_TOPS) {
    const f = Math.min(1, Math.max(0, (t.x / VIEW_W - LO) / (HI - LO)));
    const i = Math.min(3, Math.floor(f * 4));
    const cur = picks[i];
    if (!cur || t.top < cur.top) picks[i] = t;
  }
  return picks
    .filter((t): t is { x: number; top: number } => Boolean(t))
    .map((t) => ({
      xPct: Number(((t.x / VIEW_W) * 100).toFixed(2)),
      liftPct: Number((((BASE_Y - t.top) / VIEW_H) * 100).toFixed(2)),
    }));
})();

export function CyberCity() {
  return (
    <svg
      className="cyber-city"
      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
      preserveAspectRatio="xMidYMax meet"
      aria-hidden="true"
      focusable="false"
      // 内容是本模块用固定种子生成的常量 SVG 片段（无用户输入），静态装饰层。
      dangerouslySetInnerHTML={{ __html: PATTERNS + SKYLINE }}
    />
  );
}
