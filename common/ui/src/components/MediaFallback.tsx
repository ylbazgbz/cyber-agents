import { useState } from "react";
import { FileText, Play } from "lucide-react";
import { useT } from "../i18n/locale";

/**
 * 「这个媒体没画出来」时改画的一张卡片。
 *
 * 为什么不在失败处只留一句红字：用户看到的是一块空白 + 一个小破图标时，第一个问题是
 * 「这是我不该点、还是文件真的没了、还是被服务器挡住了」——这三件事完全不同，处理方式也不同。
 * 所以卡片写明三件事：**叫什么**、**为什么没画出来**（区分得开的几种原因）、**下一步点哪里**。
 *
 * 富文本与消息附件共用同一份：以前两处各写一套，于是「附件失败有下载按钮、富文本失败只有一句
 * `chat.media.failed`」这种漂移反复出现。
 *
 * 能用本机程序打开的就多给一个「打开文件」：`![](...docx)` 这种本来就没有浏览器内呈现，卡片是它的
 * 正常形态而不是失败态。
 */
export function MediaFallback({ name, reason, downloadUrl, onOpen, onRetry }: {
  name: string;
  /** 原因键已经由调用方定好（404 / 413 / 403 分得开，别用一句「失败了」混过去）。 */
  reason?: "missing" | "tooLarge" | "remote" | undefined;
  downloadUrl?: string | undefined;
  /** 用本机程序打开（拿得到真实路径且服务端允许时才给）。 */
  onOpen?: (() => void) | undefined;
  onRetry?: (() => void) | undefined;
}) {
  const t = useT();
  return (
    <span className="media-fallback" role="group" aria-label={name}>
      <FileText className="media-fallback-icon" size={22} aria-hidden="true" />
      <span className="media-fallback-body">
        <span className="media-fallback-name" title={name}>{name}</span>
        <span className="media-fallback-reason">{t(reason === "tooLarge" ? "chat.media.tooLarge" : reason === "remote" ? "chat.media.remote" : "chat.media.missing")}</span>
      </span>
      <span className="media-fallback-actions">
        {onRetry && (
          <button type="button" className="media-fallback-action" onClick={onRetry} title={t("chat.media.retry")} aria-label={`${t("chat.media.retry")} ${name}`}>
            <Play size={13} />
          </button>
        )}
        {downloadUrl && (
          <a className="media-fallback-action" href={downloadUrl} download={name} title={t("chat.attachment.download")} aria-label={`${t("chat.attachment.download")} ${name}`}>
            {t("chat.attachment.download")}
          </a>
        )}
        {onOpen && (
          <button type="button" className="media-fallback-action" onClick={onOpen} title={t("chat.attachment.openWithApp")} aria-label={`${t("chat.attachment.openWithApp")} ${name}`}>
            {t("chat.media.viewRaw")}
          </button>
        )}
      </span>
    </span>
  );
}
