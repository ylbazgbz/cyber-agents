import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CreditCard } from "lucide-react";
import { api } from "../api";
import { ContentModal, ErrorBanner } from "../components/shared";
import { useT } from "../i18n/locale";
import type { MarketOrder, MarketPayMethod } from "../types";
import { openExternal } from "../external";
import "./market-pay.css";

/**
 * 市场**支付视图**（购买弹窗）。与 `market.tsx` 分开，是为了让「收钱」这一块能整体剥掉：
 * 删掉本文件 + `market-pay.css`，再把 `market.tsx` 里唯一那处 `MarketBuyButton` / 弹窗引用
 * 一并去掉，市场浏览与安装完全不受影响。
 *
 * 这里只做展示与轮询：金额、库存、能不能买**全由服务端与上游**判定，前端不自己算钱。
 */

/** 与市场页共用的错误消息取法（`ApiError.message` 已经是给人看的中文）。 */
function message(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/** 金额展示：分 → 「¥9.90」。与 `market.tsx` 里那份同口径（CJK 环境下 `¥` 就够了）。 */
function price(cents: number, currency = "CNY"): string {
  const symbol = currency.toUpperCase() === "CNY" ? "¥" : `${currency.toUpperCase()} `;
  return `${symbol}${(cents / 100).toFixed(2)}`;
}

/**
 * 支付视图在**市场页里**的那点状态：谁买过、正在买哪个。
 *
 * 抽成 hook 而不是散在市场页里，是为了「剥掉付费」只需要改市场页的一行：
 * 把 `useMarketPay(...)` 换成 `NO_PAY`。状态本身仍然住在 React 树里（用类实例包状态
 * 不会触发重渲染，界面会停在「购买」）。
 */
export interface MarketPurchaseState {
  /** 这个商品买过没有：卡片与详情据此把「购买」换成「安装 / 下载」。 */
  owns: (slug: string) => boolean;
  /** 正在买的商品（打开购买弹窗）。`null` = 没在买。 */
  buying: { slug: string; title: string; priceCents: number } | null;
  openBuy: (target: { slug: string; title: string; priceCents: number }) => void;
  closeBuy: () => void;
  markPaid: (slug: string) => void;
}

/** 没接支付时的形状：什么也买不了，界面上不会长出「购买」按钮。 */
export const NO_PAY: MarketPurchaseState = {
  owns: () => false,
  buying: null,
  openBuy: () => undefined,
  closeBuy: () => undefined,
  markPaid: () => undefined,
};

/**
 * 我买过哪些商品 + 购买弹窗的状态。
 *
 * `userId` 变了（换账号登入/登出）就重问一次：否则换账号后「已购」还是上一个人的清单。
 */
export function useMarketPay(userId: number | undefined): MarketPurchaseState {
  const [owned, setOwned] = useState<Set<string>>(() => new Set());
  const [buying, setBuying] = useState<MarketPurchaseState["buying"]>(null);
  /** 只让最后一次提问生效：连续换账号时旧请求回来得晚，不能把新账号的清单盖掉。 */
  const epoch = useRef(0);

  useEffect(() => {
    const mine = ++epoch.current;
    setOwned(new Set());
    void api.marketPay.entitlements()
      .then((value) => { if (epoch.current === mine) setOwned(new Set(value.items)); })
      .catch(() => undefined);
  }, [userId]);

  const owns = useCallback((slug: string) => owned.has(slug), [owned]);
  const openBuy = useCallback((target: { slug: string; title: string; priceCents: number }) => setBuying(target), []);
  const closeBuy = useCallback(() => setBuying(null), []);
  const markPaid = useCallback((slug: string) => setOwned((prev) => new Set(prev).add(slug)), []);

  return useMemo(() => ({ owns, buying, openBuy, closeBuy, markPaid }), [owns, buying, openBuy, closeBuy, markPaid]);
}

/** 卡片 / 详情里的「购买 ¥x.xx」按钮：样子只在这里定义，市场页不重复那份图标与金额格式。 */
export function MarketBuyButton({ priceCents, currency, disabled, onClick }: {
  priceCents: number;
  currency?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const t = useT();
  return (
    <button className="primary" onClick={onClick} disabled={disabled}>
      <CreditCard size={14} /> {t("market.buy", { price: price(priceCents, currency) })}
    </button>
  );
}

/**
 * 购买弹窗：下单 → 微信就地扫码 / 支付宝跳浏览器 → 轮询到付完（或超时）。
 *
 * 四条约束：
 * 1. **二维码从服务端拿**（PNG base64）：前端不解析支付链接、不装 QR 库，链接也不进第三方 CDN。
 * 2. **支付宝必须走系统浏览器**（`openExternal`）：收银台要 POST 表单跳转、要 Referer，
 *    放进桌面壳的内嵌窗口既会被判钓鱼，也没法回跳。
 * 3. **轮询有终点**：过期（`expiresAt`）就停并把「已过期，重新下单」摆出来，不要永远转圈。
 * 4. **关掉弹窗就停轮询**：`alive` 守卫，否则关了还在后台每 2 秒打一次接口。
 */
export function MarketBuyModal({ slug, title, priceCents, onClose, onPaid }: {
  slug: string;
  title: string;
  priceCents: number;
  onClose: () => void;
  /** 付完了：外层据此把商品标成「已购」并把按钮换成「下载」。 */
  onPaid: (slug: string) => void;
}) {
  const t = useT();
  const [order, setOrder] = useState<MarketOrder | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [redirectUrl, setRedirectUrl] = useState<string | null>(null);
  /** 市场支持哪几种收款方式：只有一种就跳过选择，直接把那一种摆出来。 */
  const [methods, setMethods] = useState<MarketPayMethod[] | null>(null);
  const [method, setMethod] = useState<MarketPayMethod | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [placing, setPlacing] = useState(true);
  const [checking, setChecking] = useState(false);
  const paid = order?.status === "paid";
  const dead = order ? order.status === "closed" || order.status === "refunded" : false;

  // 先问这个市场能收什么钱（拉不到就当只有一种、交给上游按优先级挑：不因探测失败挡住购买）。
  useEffect(() => {
    let alive = true;
    void api.marketPay.capabilities()
      .then((caps) => {
        if (!alive) return;
        const list = caps.payMethods?.length ? caps.payMethods : (["wechat"] as MarketPayMethod[]);
        setMethods(list);
        setMethod((current) => current ?? list[0]!);
      })
      .catch(() => { if (alive) { setMethods(["wechat"]); setMethod((current) => current ?? "wechat"); } });
    return () => { alive = false; };
  }, []);

  // 下单：切换收款方式就重下一张（旧单留在库里等过期，不影响钱）。
  useEffect(() => {
    if (!method) return;
    let alive = true;
    setPlacing(true);
    setError(null);
    setQr(null);
    setRedirectUrl(null);
    void api.marketPay.createOrder([slug], `${slug}-${method}-${Date.now().toString(36)}`, method)
      .then((value) => {
        if (!alive) return;
        setOrder(value.order);
        setQr(value.qr?.pngBase64 ?? null);
        setRedirectUrl(value.redirectUrl ?? null);
      })
      .catch((value) => { if (alive) setError(message(value)); })
      .finally(() => { if (alive) setPlacing(false); });
    return () => { alive = false; };
  }, [slug, method]);

  // 付款轮询：每 2 秒查一次本地订单状态；`expiresAt` 过了就停（别让用户对着过期二维码发呆）。
  useEffect(() => {
    if (!order || order.status !== "pending") return;
    let alive = true;
    const deadline = order.expiresAt ? Date.parse(order.expiresAt) : NaN;
    const timer = setInterval(() => {
      if (!Number.isNaN(deadline) && Date.now() > deadline) {
        clearInterval(timer);
        return;
      }
      void api.marketPay.order(order.orderId)
        .then((value) => {
          if (!alive) return;
          setOrder(value.order);
          if (value.order.status === "paid") onPaid(slug);
        })
        .catch(() => undefined);
    }, 2000);
    return () => { alive = false; clearInterval(timer); };
  }, [order, onPaid, slug]);

  /** 「我已经付了」：主动去微信查一次（回调丢了也能立刻对齐，不用等轮询超时）。 */
  const sync = async () => {
    if (!order) return;
    setChecking(true);
    setError(null);
    try {
      const value = await api.marketPay.syncOrder(order.orderId);
      setOrder(value.order);
      if (value.order.status === "paid") onPaid(slug);
    } catch (value) {
      setError(message(value));
    } finally {
      setChecking(false);
    }
  };

  return (
    <ContentModal title={t("market.buy.title")} onClose={onClose}>
      <div className="market-buy">
        <p className="market-buy-line">
          <strong>{title}</strong>
          <span className="market-buy-price">{price(priceCents)}</span>
        </p>
        {error && <ErrorBanner text={error} />}
        {methods && methods.length > 1 && !paid && !dead && (
          <div className="market-buy-methods">
            {methods.map((value) => (
              <button
                key={value}
                className={value === method ? "primary" : "secondary"}
                onClick={() => setMethod(value)}
                disabled={placing}
              >
                {t(`market.buy.method.${value}`)}
              </button>
            ))}
          </div>
        )}
        {placing && <p className="market-conflict-text">{t("market.buy.placing")}</p>}
        {order && (
          <>
            {paid ? (
              <p className="market-buy-done">{t("market.buy.paid")}</p>
            ) : dead ? (
              <p className="market-callout"><AlertTriangle size={14} aria-hidden="true" /><span>{t("market.buy.closed")}</span></p>
            ) : order.provider === "alipay" ? (
              /* 支付宝：收银台在浏览器里，付完不回软件——点「我付过了」让服务端去查单对齐。 */
              <>
                <p className="market-buy-hint">{t("market.buy.alipayHint")}</p>
                {redirectUrl && (
                  <button className="primary" onClick={() => openExternal(redirectUrl)}>
                    {t("market.buy.openAlipay")}
                  </button>
                )}
                {order.expiresAt && (
                  <p className="market-buy-facts">{t("market.buy.expiresAt", { time: new Date(order.expiresAt).toLocaleTimeString() })}</p>
                )}
              </>
            ) : (
              <>
                {qr
                  ? <img className="market-buy-qr" src={`data:image/png;base64,${qr}`} alt={t("market.buy.qrAlt")} width={200} height={200} />
                  : <p className="market-conflict-text">{t("market.buy.noQr")}</p>}
                <p className="market-buy-hint">{t("market.buy.hint")}</p>
                {order.expiresAt && (
                  <p className="market-buy-facts">{t("market.buy.expires", { time: new Date(order.expiresAt).toLocaleTimeString() })}</p>
                )}
              </>
            )}
            <p className="market-buy-facts">
              <span>{t("market.buy.orderNo", { no: order.orderNo })}</span>
              <span>{t("market.buy.amount", { amount: price(order.amountCents, order.currency) })}</span>
            </p>
          </>
        )}
        <div className="market-detail-actions">
          <button className="secondary" onClick={onClose}>{t("market.close")}</button>
          {order && order.status !== "paid" && order.status !== "refunded" && (
            /* 已关闭的单也留「我付过了」：收银台可能在本地关单之后仍被付掉（超时关单没生效 /
               用户在别处付的），只给 pending 显示按钮时，付了钱的人在这里对不上账。 */
            <button className="primary" onClick={() => void sync()} disabled={checking}>{t("market.buy.sync")}</button>
          )}
        </div>
      </div>
    </ContentModal>
  );
}
