/**
 * 整界面缩放倍率（根元素 zoom，默认 110%，见 tokens.css 的 --ui-scale）。
 *
 * 根元素套了 zoom 之后，脚本里量像素要分两套单位：
 *   · getBoundingClientRect / clientX / clientY —— 视口像素（乘过 zoom，和肉眼看到的屏幕一致）；
 *   · scrollLeft / scrollTop / clientWidth / style 里写的 px —— 样式像素（没乘 zoom）。
 * 两套混算会差 10%，所以拖动、贴边、弹层定位、缩放锚点这类几何换算前，先除一下这个倍率。
 */
export function uiScale(): number {
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("zoom"));
  return Number.isFinite(value) && value > 0 ? value : 1;
}
