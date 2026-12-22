import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, ExternalLink, Minus, Plus, RotateCcw, X } from "lucide-react";
import { useT } from "../i18n/locale";
import { imageViewer, useImageViewer } from "../image-viewer";
import { openLocalPath } from "../preview-store";
import { uiScale } from "../ui-scale";

/**
 * 大图查看器：**唯一**一份看大图的实现，消息附件图与富文本里的图都走这里。
 *
 * 为什么只有一份：在这之前，消息附件图点开是 `views/chat.tsx` 里的灯箱、富文本里的图点不开、
 * 抽屉里的图又是 `PreviewDrawer` 的第三种画法。三份缩放手感互相漂移，用户也记不住哪张图在哪能放大。
 *
 * 类名**必须**保留 `image-lightbox`：`PreviewDrawer.tsx` 里 Esc 的处理器靠
 * `document.querySelector(".image-lightbox")` 判断「谁在最上层」，改名会让一次 Esc 同时关掉两个。
 *
 * 缩放走「容器滚动 + 像素尺寸」，不用 `transform: scale`：后者不参与布局，滚不出超出的部分，
 * 而且放大后的位图是 GPU 拉伸的、比浏览器按新尺寸重新光栅化更糊——而「点开看细节」要的恰恰是清晰度。
 *
 * 手感按系统看图软件对齐：**滚轮连续缩放**（以光标为锚点，光标下那点不动）、**按住拖动平移**、
 * 双击在「适应窗口」与 2 倍之间切换。以前是 `[1, 1.5, 2, 3, 4]` 五个档位、只能点按钮：
 * 一步跳一大格，想看的位置常常正好在两个档位之间。
 *
 * 缩放值放 `ref`、样式直接写 DOM，不走 React state：滚轮是高频事件，每次重渲染再等布局会把
 * 「跟手」拖成「一格一格地追」。state 只留一个百分比给顶栏显示。
 *
 * 流畅度的两处取舍：
 * 1. **不叠整屏 backdrop-filter**：全屏模糊要求整个视口每帧重新合成，缩放/拖动最容易掉帧；
 *    改用更深一档的纯色蒙层，模糊只留在顶栏与箭头这种小面积元素上。
 * 2. **滚轮按帧合并**：触控板一秒能发上百个 wheel 事件，每个事件都读一次几何（强制同步布局）
 *    会让画面落在光标后面。攒到下一帧只算一次。
 */

/** 下限：1 = 适应窗口（再小没有意义，等于缩小看）。 */
const MIN_ZOOM = 1;
/** 上限按「像素级看细节」定：原图再放大也是插值。 */
const MAX_ZOOM = 8;
/** 每格滚轮（deltaY≈100）的倍率→约 1.16 倍/格，与系统看图软件同量级。 */
const WHEEL_RATE = 1.0015;
/** 顶栏按钮与键盘的台阶。 */
const STEP = 1.4;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 1000) / 1000));
}

/** 图片在内容区里的左侧偏移：小图居中、大图贴左上（CSS 用 `safe center`，两态与这里一致）。 */
function offset(viewport: number, content: number): number {
  return Math.max(0, (viewport - content) / 2);
}

/** 舞台的内容区（去掉 padding）在样式像素里的位置与尺寸——滚动与居中都以它为基准。
 *  scrollLeft / 图片 width 都是样式像素；getBoundingClientRect 是视口像素（乘过根元素 zoom），
 *  所以先把矩形除以缩放倍率（见 ui-scale.ts），三套量才在同一单位上。 */
function contentBox(stage: HTMLDivElement): { left: number; top: number; width: number; height: number } {
  const rect = stage.getBoundingClientRect();
  const scale = uiScale();
  const style = getComputedStyle(stage);
  const padL = parseFloat(style.paddingLeft) || 0;
  const padR = parseFloat(style.paddingRight) || 0;
  const padT = parseFloat(style.paddingTop) || 0;
  const padB = parseFloat(style.paddingBottom) || 0;
  return {
    left: rect.left / scale + padL,
    top: rect.top / scale + padT,
    width: Math.max(rect.width / scale - padL - padR, 1),
    height: Math.max(rect.height / scale - padT - padB, 1),
  };
}

export function ImageViewer() {
  const t = useT();
  const state = useImageViewer();
  /** 只用于顶栏百分比与按钮禁用态。 */
  const [zoomView, setZoomView] = useState(1);
  /** 退场动画期间为 true：DOM 还在，CSS 播完才真正 close。 */
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<number | null>(null);
  /** 同一帧内的多次滚轮合并成一次缩放。 */
  const wheelRef = useRef<{ delta: number; x: number; y: number } | null>(null);
  const wheelRaf = useRef<number | null>(null);
  /** 按钮/键盘缩放临时挂过渡；滚轮不能挂，否则追不上手。 */
  const smoothTimer = useRef<number | null>(null);
  /** 真正的当前缩放。 */
  const zoomRef = useRef(1);
  /** 适应窗口时的像素尺寸，缩放都以它为基准；没量到之前不接滚轮。 */
  const baseRef = useRef<{ w: number; h: number } | null>(null);
  /** 拖动平移：记下按下的指针位置与当时的滚动位置，移动时反向滚容器。 */
  const dragRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  /** 「点一下关掉」要等双击的第二下：等不到才关，否则双击放大会先把灯箱关掉。 */
  const clickTimer = useRef<number | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const open = state !== null;
  const image = open ? state.images[state.index] : undefined;
  const multi = (state?.images.length ?? 0) > 1;
  const zoomed = zoomView > MIN_ZOOM;

  /** 量一次「适应窗口」的像素尺寸；换图、窗口尺寸变了都重量。 */
  const measure = (): void => {
    const img = imgRef.current;
    if (!img || !img.complete) return;
    // 解码完才淡入：否则淡入动画先播完、图片后到，看到的是「空框 → 硬切」。
    img.classList.add("is-ready");
    const rect = img.getBoundingClientRect();
    const scale = uiScale();
    if (rect.width > 0 && rect.height > 0) baseRef.current = { w: rect.width / scale, h: rect.height / scale };
  };

  /**
   * 带退场动画的关闭：DOM 再留 140ms 把淡出播完。
   * 定义在键盘 effect 之前——effect 的依赖数组在渲染中就要取值，放后面会撞上暂时性死区。
   */
  const requestClose = useCallback((): void => {
    if (closeTimer.current !== null) return;
    setClosing(true);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setClosing(false);
      imageViewer.close();
    }, 140);
  }, []);

  const reset = (): void => {
    const stage = stageRef.current;
    const img = imgRef.current;
    zoomRef.current = MIN_ZOOM;
    if (img) { img.style.width = ""; img.style.height = ""; img.style.maxWidth = ""; img.style.maxHeight = ""; }
    if (stage) {
      stage.classList.remove("is-zoomed");
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    }
    setZoomView(MIN_ZOOM);
  };

  // 换一张就回到「适应窗口」：上一张放大到 8 倍，下一张直接糊一脸很意外。
  useEffect(() => { reset(); baseRef.current = null; }, [state?.index, open]);

  /**
   * 缩放并让锚点下的内容留在原地。
   *
   * 锚点是**指针位置**（滚轮）、窗口中心（按钮/键盘）。几何量全部自己算，因为这里要的是
   * 「同步生效」——写 DOM 样式后立刻读 `scrollWidth` 就能拿到新布局，不必等下一帧（等一帧
   * 在滚轮连发时会让锚点一格一格地漂）。
   *
   * 布局两态：内容比视口小时居中（无滚动），比视口大时贴左上（可滚）。所以滚动的原点在两态之间
   * 差一个 `offset`，`u = ax·视口 - offset + 滚动` 才是「光标在第几分之几处」，缩放按这个比例走。
   */
  const applyZoom = (nextZoom: number, anchor?: { x: number; y: number }, animate = false): void => {
    const stage = stageRef.current;
    const img = imgRef.current;
    const base = baseRef.current;
    if (!stage || !img || !base) return;

    if (animate) {
      // 先挂过渡并强制一次样式计算：同一帧里「加 class + 改尺寸」会被合并成一次样式变更，
      // transition 根本不触发（点了还是硬跳）。这一次回流只发生在点击/按键，不在滚轮路径上。
      stage.classList.add("is-smooth");
      void stage.offsetWidth;
      if (smoothTimer.current !== null) window.clearTimeout(smoothTimer.current);
      smoothTimer.current = window.setTimeout(() => {
        smoothTimer.current = null;
        stage.classList.remove("is-smooth");
      }, 320);
    }

    const next = clampZoom(nextZoom);
    const prev = zoomRef.current;
    if (Math.abs(next - prev) < 0.005) return;

    const scale = uiScale();
    const box = contentBox(stage);
    // 锚点来自事件坐标（视口像素，乘过 zoom），折成和 box 同一套的样式像素。
    const point = anchor ? { x: anchor.x / scale, y: anchor.y / scale } : { x: box.left + box.width / 2, y: box.top + box.height / 2 };

    // 旧布局下「指针落在图片的第几分之几处」。用图片自己的矩形，而不是容器+滚动推算：
    // 图片可能比内容区小（居中），此时容器滚动永远是 0，只有图片矩形能给出真实比例。
    const oldRect = img.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (point.x - oldRect.left / scale) / Math.max(oldRect.width / scale, 1)));
    const fy = Math.min(1, Math.max(0, (point.y - oldRect.top / scale) / Math.max(oldRect.height / scale, 1)));

    zoomRef.current = next;
    setZoomView(next);
    img.style.width = `${base.w * next}px`;
    img.style.height = `${base.h * next}px`;
    img.style.maxWidth = "none";
    img.style.maxHeight = "none";
    stage.classList.toggle("is-zoomed", next > MIN_ZOOM);

    // 让同一个「图内点」留回指针下面：先算出新的图片左上角该在哪，再由它反推滚动位置。
    const targetLeft = point.x - fx * base.w * next;
    const targetTop = point.y - fy * base.h * next;
    stage.scrollLeft = box.left + offset(box.width, base.w * next) - targetLeft;
    stage.scrollTop = box.top + offset(box.height, base.h * next) - targetTop;
  };

  // 打开、换图后量一次尺寸（图片可能是缓存的，`onLoad` 不会再来）。
  useEffect(() => {
    if (!open) return;
    measure();
  }, [open, state?.index]);

  // 窗口尺寸变了，基准尺寸就不成立了：回到适应窗口重新量，免得按旧尺寸算出一张越界的图。
  useEffect(() => {
    if (!open) return;
    const onResize = (): void => { reset(); baseRef.current = null; measure(); };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);

  /**
   * 键盘只在这个查看器**开着**时挂，并且**只挂这一份**。
   *
   * 依赖 `open`：effect 在关闭时一定跑清理。以前灯箱的 Esc 监听挂在 `[]` 上却依赖会话状态，
   * 换目标时旧实例不清理，叠加的监听会让一次按键跳两帧（评审 C 指出的现存 bug）。
   *
   * capture 阶段 + `stopPropagation`：查看器在最上层（z-index 60），Esc 只该关它，
   * 不该连抽屉一起关，也不该让下面那一层的处理再跑一遍。
   */
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      // 输入框里的方向键是移动光标，不是翻图。
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        requestClose();
        return;
      }
      if (multi && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        imageViewer.step(event.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (event.key === "+" || event.key === "=") { event.preventDefault(); applyZoom(zoomRef.current * STEP, undefined, true); return; }
      if (event.key === "-" || event.key === "_") { event.preventDefault(); applyZoom(zoomRef.current / STEP, undefined, true); return; }
      if (event.key === "0") { event.preventDefault(); reset(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, multi, requestClose]);

  /**
   * 滚轮缩放。
   *
   * 用原生监听而不是 React 的 `onWheel`：要 `passive: false` 才拦得住整页滚动，合成事件拦不住。
   * `deltaMode` 三种单位（像素/行/页）折成同一量纲，鼠标与触控板手感才一致。
   */
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !open) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      if (!baseRef.current) measure();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1;
      const delta = (event.deltaY === 0 ? event.deltaX : event.deltaY) * unit;
      if (delta === 0) return;
      // 攒到下一帧再算：触控板一秒上百个事件，同帧只做一次缩放（一次几何读写）。
      const pending = wheelRef.current;
      wheelRef.current = { delta: (pending?.delta ?? 0) + delta, x: event.clientX, y: event.clientY };
      if (wheelRaf.current !== null) return;
      wheelRaf.current = window.requestAnimationFrame(() => {
        wheelRaf.current = null;
        const batch = wheelRef.current;
        if (!batch) return;
        wheelRef.current = null;
        // 乘性缩放：任意倍率下手感一致，也不会在 1 附近爬不动。
        applyZoom(zoomRef.current * Math.pow(WHEEL_RATE, -batch.delta), { x: batch.x, y: batch.y });
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      stage.removeEventListener("wheel", onWheel);
      if (wheelRaf.current !== null) { window.cancelAnimationFrame(wheelRaf.current); wheelRaf.current = null; }
    };
  }, [open]);

  const cancelClick = (): void => {
    if (clickTimer.current !== null) { window.clearTimeout(clickTimer.current); clickTimer.current = null; }
  };

  if (!image) return null;

  const download = (): void => {
    const link = document.createElement("a");
    link.href = image.url;
    link.download = image.name;
    link.click();
  };

  /** 拖动 = 滚容器（原生滚动，不需要自己算平移）。适应窗口时整张图都在，拖动无意义。 */
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    const stage = stageRef.current;
    if (!stage || event.button !== 0 || zoomRef.current <= MIN_ZOOM) return;
    dragRef.current = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    stage.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const stage = stageRef.current;
    const start = dragRef.current;
    if (!stage || !start) return;
    const scale = uiScale();
    stage.scrollLeft = start.left - (event.clientX - start.x) / scale;
    stage.scrollTop = start.top - (event.clientY - start.y) / scale;
  };
  const onPointerUp = (): void => { dragRef.current = null; };

  /** 双击：放大回「适应窗口」，适应窗口时放大到 2 倍——比翻档位快，也是最顺手的「看细节」。 */
  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    cancelClick();
    if (zoomRef.current > MIN_ZOOM) reset();
    else applyZoom(2, { x: event.clientX, y: event.clientY }, true);
  };

  return (
    <div className={`image-lightbox${closing ? " is-closing" : ""}`} role="dialog" aria-modal="true" aria-label={image.name}>
      <div className="image-lightbox-bar" onClick={(event) => event.stopPropagation()}>
        <span className="image-lightbox-name" title={image.name}>{image.name}</span>
        {multi && (
          <span className="image-lightbox-count">{t("viewer.count", { index: (state?.index ?? 0) + 1, total: state?.images.length ?? 1 })}</span>
        )}
        {/* 百分比只在实际放大后出现：适应窗口时写 100% 是噪音。 */}
        {zoomed && <span className="image-lightbox-zoom">{Math.round(zoomView * 100)}%</span>}
        <span className="image-lightbox-hint">{t("viewer.hint")}</span>
        <div className="image-lightbox-actions">
          <button type="button" className="icon-button" onClick={() => applyZoom(zoomRef.current / STEP, undefined, true)} disabled={!zoomed} title={t("viewer.zoomOut")} aria-label={t("viewer.zoomOut")}>
            <Minus size={17} strokeWidth={1.8} />
          </button>
          <button type="button" className="icon-button" onClick={reset} disabled={!zoomed} title={t("viewer.zoomReset")} aria-label={t("viewer.zoomReset")}>
            <RotateCcw size={16} strokeWidth={1.8} />
          </button>
          <button type="button" className="icon-button" onClick={() => applyZoom(zoomRef.current * STEP, undefined, true)} disabled={zoomView >= MAX_ZOOM} title={t("viewer.zoomIn")} aria-label={t("viewer.zoomIn")}>
            <Plus size={17} strokeWidth={1.8} />
          </button>
          {/* 缩放是一组、文件操作是一组、关闭自成一格：六七个按钮平铺一排会糊成一团浆糊。 */}
          <span className="image-lightbox-sep" aria-hidden="true" />
          {image.filePath && (
            <button type="button" className="icon-button" onClick={() => { requestClose(); void openLocalPath(image.filePath!); }} title={t("preview.open")} aria-label={t("preview.open")}>
              <ExternalLink size={17} strokeWidth={1.8} />
            </button>
          )}
          <button type="button" className="icon-button" onClick={download} title={t("chat.attachment.download")} aria-label={t("chat.attachment.download")}>
            <Download size={17} strokeWidth={1.8} />
          </button>
          <button type="button" className="icon-button is-close" onClick={requestClose} title={t("chat.image.close")} aria-label={t("chat.image.close")}>
            <X size={18} strokeWidth={1.8} />
          </button>
        </div>
      </div>
      <div
        ref={stageRef}
        className="image-lightbox-stage"
        onClick={(event) => {
          event.stopPropagation();
          // 适应窗口时点一下就关（沿用旧手感）；放大后点图是在看细节，误关很烦，交给 Esc / 关闭按钮。
          if (zoomRef.current > MIN_ZOOM) return;
          cancelClick();
          clickTimer.current = window.setTimeout(() => { clickTimer.current = null; requestClose(); }, 240);
        }}
        onDoubleClick={onDoubleClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {/* key=url：换图时重建节点，淡入动画重新播一遍，而不是硬切。 */}
        <img key={image.url} ref={imgRef} src={image.url} alt={image.name} onLoad={measure} draggable={false} />
      </div>
      {multi && (
        <>
          <button
            type="button"
            className="image-lightbox-nav is-prev"
            onClick={(event) => { event.stopPropagation(); imageViewer.step(-1); }}
            title={t("viewer.prev")}
            aria-label={t("viewer.prev")}
          >
            <ChevronLeft size={24} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className="image-lightbox-nav is-next"
            onClick={(event) => { event.stopPropagation(); imageViewer.step(1); }}
            title={t("viewer.next")}
            aria-label={t("viewer.next")}
          >
            <ChevronRight size={24} strokeWidth={1.8} />
          </button>
        </>
      )}
    </div>
  );
}
