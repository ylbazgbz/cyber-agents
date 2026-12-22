import type { MarketPay } from "../../engine/market/pay.js";
import { EntitlementsCache } from "../../engine/market/pay.js";
import { MarketError } from "../../engine/market/client.js";
import type { MarketAccount } from "../../engine/market/auth.js";
import type { MarketClient } from "../../engine/market/client.js";
import type { GlobalSettingsStore } from "../../engine/settings/global.js";
import { ApiError, readJson } from "../http.js";
import type { Route } from "../router.js";
import { marketEnabled, syncMarketBaseUrl } from "./market-config.js";

/**
 * 市场**支付路由**（订单 / 已购 / 作者销量）。
 *
 * 剥掉付费只需删这一份 + `engine/market/pay.ts` + UI 的 `views/market-pay.tsx` + `market-pay.css`，
 * 再摘掉 `app.ts` 里那一处 `...createMarketPayRoutes(...)`。所以：
 *
 * 1. 这里**只允许**出现支付链路的东西。免费商品会用到的一律留在 `routes/market.ts`。
 * 2. 不 import `routes/market.ts`，反过来 `market.ts` 只按可选依赖用它（`marketPay?`）——
 *    单向依赖，删掉本文件不需要改市场那份的业务逻辑。
 * 3. 三条纪律与上游契约一致：金额全由上游算、买没买只认上游 entitlements、下单带 `clientRequestId`。
 *
 * 开关与基址走 `market-config.ts` 那两个纯函数：关闭市场对市场层与支付层必须是**同一个判据**
 * （“关闭 = 平台不再出去网”这条承诺不分层）。
 */

export interface MarketPayRouteDeps {
  market: MarketClient;
  /** 账号：登录态与带 token 的请求头。缺了就是「本构建没有账号子系统」：读接口回空、写接口 503。 */
  marketAccount?: MarketAccount;
  /** 支付层引擎（订单/已购/销量）。缺了整组路由不注册。 */
  marketPay?: MarketPay;
  globalSettings?: GlobalSettingsStore;
}

function marketError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  // `extra` 是上游 `error.fields`（如验证码还剩几次）：界面要拿它说人话，别丢在服务端日志里（01#9）。
  if (error instanceof MarketError) return new ApiError(error.status, error.message, error.code, error.extra ? { fields: error.extra } : undefined);
  return new ApiError(500, error instanceof Error ? error.message : String(error), "market_error");
}

export function createMarketPayRoutes(deps: MarketPayRouteDeps): Route[] {
  const { market, marketAccount, marketPay } = deps;
  // 没有支付层 = 这是剥掉付费的构建：整组路由不存在（而不是存在但一律 503——那会让界面
  // 以为「有个功能暂时坏了」，而真相是「这个构建没有这项能力」）。
  if (!marketPay) return [];
  const pay: MarketPay = marketPay;
  const enabled = (): boolean => marketEnabled(deps.globalSettings);

  function requireMarketOpen(): void {
    syncMarketBaseUrl(market, deps.globalSettings);
    if (!enabled()) throw new ApiError(403, "市场已在设置里关闭，打开后才能上架或查看销量", "market_disabled");
  }

  async function requireSignedIn(): Promise<MarketAccount> {
    if (!marketAccount) throw new ApiError(503, "市场账号不可用", "market_unavailable");
    if (!(await marketAccount.session())) throw new ApiError(401, "需要先登录市场", "unauthenticated");
    return marketAccount;
  }

  /** 已购清单（`/api/market/entitlements`）的 60 秒缓存：付款成功后立即作废。 */
  const cache = new EntitlementsCache();

  return [
    // ── 作者销量 ────────────────────────────────────────────────────────────
    {
      method: "GET", path: "/api/market/author/sales",
      // 明细 + 分成/提款口径一起给：界面一次渲染完，不用两个请求排队。
      handler: async ({ url }) => {
        requireMarketOpen();
        await requireSignedIn();
        const cursor = url.searchParams.get("cursor") ?? undefined;
        const [orders, summary] = await Promise.all([
          pay.myOrders(cursor).catch((error) => { throw marketError(error); }),
          pay.mySummary().catch((error) => { throw marketError(error); }),
        ]);
        // 上游分页（每页 200 条），`nextCursor` 必须透传：以前只回 `orders.items`，第 201 条起静默消失（06#2）。
        return { orders: orders.items, nextCursor: orders.nextCursor ?? null, summary };
      },
    },

    // ── 收款能力（购买弹窗长什么样）──────────────────────────────────────────
    {
      method: "GET", path: "/api/market/capabilities",
      // 收款方式必须**问上游**，不能在本地猜：猜错的后果是弹窗只长微信二维码，
      // 用户根本看不到支付宝入口（2026-11-24 实测：hub 报 `["wechat","alipay"]`，
      // 本地缺这条路由 → 弹窗退化成只有微信）。
      handler: async () => {
        if (!enabled()) throw new ApiError(403, "市场已在设置里关闭", "market_disabled");
        syncMarketBaseUrl(market, deps.globalSettings);
        const caps = await pay.capabilities().catch((error) => { throw marketError(error); });
        // 只透传界面真正用得上的字段：`payMethods` 决定长哪个入口，`wallet` 决定有没有钱包页。
        return {
          wallet: Boolean(caps?.wallet),
          paidPublishing: Boolean(caps?.paidPublishing),
          payMethods: Array.isArray(caps?.payMethods) ? caps.payMethods : undefined,
        };
      },
    },

    // ── 订单（微信 Native 扫码 / 支付宝跳板）──────────────────────────────────
    //
    // 这几条只做代理与取二维码，**价格与库存判断全在 hub**：本地再算一遍金额，就有一份
    // 会和上游分叉的账（分叉的那一天，用户付的和我记的对不上）。
    {
      method: "POST", path: "/api/market/orders",
      handler: async ({ request }) => {
        if (!enabled()) throw new ApiError(403, "市场已在设置里关闭，打开后才能购买", "market_disabled");
        syncMarketBaseUrl(market, deps.globalSettings);
        await requireSignedIn();
        const body = await readJson(request);
        const raw = body.items;
        const items = Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string" && value.trim() !== "") : [];
        if (!items.length) throw new ApiError(400, "要买哪个？items 不能为空", "market_bad_request");
        if (items.length > 20) throw new ApiError(400, "一次最多买 20 个", "market_bad_request");
        const clientRequestId = typeof body.clientRequestId === "string" && body.clientRequestId.length <= 64
          ? body.clientRequestId
          : undefined;
        // `provider` 由用户选（有多个通道时界面给选择）；不带就交给上游按优先级挑。
        const provider = body.provider === "alipay" || body.provider === "wechat" ? body.provider : undefined;
        return await pay.createOrder(items, clientRequestId, provider).catch((error) => { throw marketError(error); });
      },
    },
    {
      method: "GET", path: "/api/market/orders/:id",
      handler: async ({ params }) => {
        await requireSignedIn();
        const orderId = Number(params.id);
        if (!Number.isInteger(orderId) || orderId <= 0) throw new ApiError(400, "订单号不对", "market_bad_request");
        return { order: await pay.order(orderId).catch((error) => { throw marketError(error); }) };
      },
    },
    {
      method: "POST", path: "/api/market/orders/:id/sync",
      handler: async ({ params }) => {
        await requireSignedIn();
        const orderId = Number(params.id);
        if (!Number.isInteger(orderId) || orderId <= 0) throw new ApiError(400, "订单号不对", "market_bad_request");
        const order = await pay.syncOrder(orderId).catch((error) => { throw marketError(error); });
        // 付完款了：已购清单必然变了，把缓存作废让下一次读拿到新的。
        if (order.status === "paid") cache.invalidate();
        return { order };
      },
    },

    // ── 我买过什么 ──────────────────────────────────────────────────────────
    {
      method: "GET", path: "/api/market/entitlements",
      handler: async () => {
        // 未登录不该 401：界面要能问「我买过什么」这一句，答案可以是「没登录」。
        if (!marketAccount) return { items: [] as string[], signedIn: false };
        const signed = await marketAccount.session().catch(() => null);
        if (!signed) { cache.invalidate(); return { items: [] as string[], signedIn: false }; }
        const userId = signed.user?.id;
        const remembered = userId === undefined ? null : cache.get(userId);
        if (remembered) return { items: [...remembered], signedIn: true, cached: true };
        const items = await pay.entitlements().catch(() => null);
        // 拿不到（上游挂了）不写缓存、也不把「我买过什么」变成空集：一次失败不该冻一分钟。
        if (items === null) return { items: [] as string[], signedIn: true, unverified: true };
        if (userId !== undefined) cache.set(userId, items);
        return { items: [...items], signedIn: true };
      },
    },
  ];
}
