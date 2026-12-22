import { useT } from "../i18n/locale";
import { Download, PanelRightOpen } from "lucide-react";

/**
 * 「消息里显示出来的东西」旁边的两个出口：**在右侧抽屉打开**、**下载**。
 *
 * 位置是**素材下方一整行**：名字与大小在左、两个出口贴右端（2026-12-10 用户：「显示图片怎么
 * 不列图片名称」「格式不好」）。此前一串反复：先是竖排"名字+大小+按钮"把素材挤到 60px 宽，
 * 于是 2026-12-06 改成只留两个图标、名字进悬停提示；但只看图不带名字，用户认不出是哪张。
 * 现在名字回到屏幕上，但**不再占素材旁边的横向空间**——整行在素材下方，长名单行截断。
 * 窄容器由 CSS 退回上下（见 chat.css 的 520px 断点）。
 *
 * 为什么单独一个组件：同一条规则要在四处生效——富文本里的图/视频/音频，消息附件里的图/视频/音频。
 * 以前每处各写一遍 figcaption，于是「附件图有下载按钮、富文本图没有」「视频连抽屉入口都没有」
 * 这类漂移反复出现（2026-12-06 用户：「任意一个显示的都要加右侧抽屉打开的链接」）。
 *
 * 只有**真的能在抽屉里打开**时才出现抽屉按钮（评审 C 指出的 P0）：
 * - 有本机真实路径（`filePath`）→ 抽屉预览这个文件；
 * - `http(s)` 地址 → 走 `openPreviewUrl`（它会先问服务端能不能嵌，拒框时自己开新标签）。
 *   以前这条被当作「没有本机路径，不给按钮」，但抽屉本来就能显示网页，等于少给了一个用户要的入口；
 * - `data:` / `blob:` → 真的没有抽屉入口，按钮不出现，而不是给一个点了没反应的图标。
 *
 * 大小是可选的：富文本里拿不到字节数（渲染期不发请求），消息附件拿得到。
 */
export function MediaCaption({ name, sizeText, downloadUrl, filePath, onOpenDrawer }: {
  name: string;
  sizeText?: string | undefined;
  /** 能下载的地址（附件通道或本机文件通道）。没有就不显示下载按钮。 */
  downloadUrl?: string | undefined;
  /** 本机真实路径（有则在抽屉里能预览、能下载、能用本机程序打开）。可选，只用于文案与 tracing。 */
  filePath?: string | undefined;
  /** 抽屉入口的动作。由调用方给：富文本走模块 store（渲染结果被缓存，不能接 props）。 */
  onOpenDrawer?: (() => void) | undefined;
}) {
  const t = useT();
  const drawer = Boolean(onOpenDrawer);
  const label = sizeText ? `${name} · ${sizeText}` : name;
  // 没有出口（data:/blob: 之类）就整块不出现，不留一个空容器占位。
  if (!drawer && !downloadUrl) return null;
  return (
    <span className="media-caption">
      {/* 名字与大小在左，出口图标在右：同一条规则覆盖四处媒体（富文本图/视频/音频、消息附件）。 */}
      <span className="media-caption-text" title={label}>
        <span className="media-caption-name">{name}</span>
        {sizeText && <span className="media-caption-size">{sizeText}</span>}
      </span>
      <span className="media-caption-actions">
          {drawer && (
            <button
              type="button"
              className="attachment-chip-action"
              onClick={() => onOpenDrawer?.()}
              title={`${t("media.openDrawer")} · ${label}`}
              aria-label={`${t("media.openDrawer")} ${name}`}
            >
              <PanelRightOpen size={13} />
            </button>
          )}
        {downloadUrl && (
          <a
            className="attachment-chip-action"
            href={downloadUrl}
            download={name}
            title={`${t("chat.attachment.download")} · ${label}`}
            aria-label={`${t("chat.attachment.download")} ${name}`}
          >
            <Download size={13} />
          </a>
        )}
      </span>
    </span>
  );
}
