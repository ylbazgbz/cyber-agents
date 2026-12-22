import { useSyncExternalStore } from "react";

/**
 * 大图查看器（灯箱）的状态：模块级 store + 一个挂在 App 根上的实例。
 *
 * 为什么不放在 `Chat` 的 state 里（以前就是）：
 *
 * 1. **富文本里的图片点不开**。`Markdown` 的渲染结果被模块级 `blockCache` 缓存（见
 *    `components/Markdown.tsx`），缓存的是**渲染好的 element**——往里传一个"打开大图"的回调，
 *    这个回调会被冻在缓存里，切了会话/换了视图仍然打到旧闭包。模块 store 没有这个问题：
 *    组件只 import 一个函数，不经过 props。
 * 2. **两套看图 UI 会漂移**。消息附件的灯箱在 `views/chat.tsx`、抽屉里的图片在 `PreviewDrawer.tsx`，
 *    再给富文本加第三处，就是三份缩放逻辑。现在只有这一份。
 *
 * 与 `preview-store` 的分工不变：**看**一眼 → 这里（盖住窗口、不看排版）；**用/读** → 抽屉。
 * 灯箱上给一个「在抽屉里打开」的出口，想看元信息（大小、能否下载、随文件更新刷新）时走那条。
 */
export interface ViewerImage {
  /** 已经能取到字节的地址（`/api/local-file?…`、附件通道、`https:`、`data:`）。 */
  url: string;
  name: string;
  /** 本机绝对路径（有就说明可进抽屉）；富文本里的 `file:///…` 会带上。 */
  filePath?: string;
}

/** `null` = 关着。`index` 指向 `images` 里当前这张。 */
interface ViewerState {
  images: ViewerImage[];
  index: number;
}

let state: ViewerState | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export const imageViewer = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  snapshot(): ViewerState | null {
    return state;
  },
  /** 打开：`images` 是「能左右翻的这一组」，`index` 是点的那一张在组里的位置。 */
  open(images: ViewerImage[], index = 0): void {
    if (!images.length) return;
    state = { images, index: Math.min(Math.max(index, 0), images.length - 1) };
    emit();
  },
  close(): void {
    if (!state) return;
    state = null;
    emit();
  },
  /** 左右翻只在这组里循环；只有一张时不动（调用方据此隐藏按钮）。 */
  step(delta: 1 | -1): void {
    if (!state || state.images.length < 2) return;
    const size = state.images.length;
    state = { ...state, index: (state.index + delta + size) % size };
    emit();
  },
};

/** 打开一张（或一组）。`current` 必须在 `images` 里——按 `url` 找不到了就退回第一张。 */
export function openImageViewer(images: ViewerImage[], current?: ViewerImage): void {
  if (!images.length) return;
  const index = current ? images.findIndex((item) => item.url === current.url && item.name === current.name) : 0;
  imageViewer.open(images, index < 0 ? 0 : index);
}

export function useImageViewer(): ViewerState | null {
  return useSyncExternalStore(imageViewer.subscribe, imageViewer.snapshot, imageViewer.snapshot);
}
