/**
 * 市场**支付层** —— 订单、已购授权、作者销量。
 *
 * 为什么单独一层：市场本身（浏览 / 详情 / 安装 / 上架）与「收钱」是两件可以分开的事。要剥掉付费，
 * 只需要删掉这一份 + `routes/market-pay.ts` + UI 的 `views/market-pay.tsx` + `market-pay.css`，
 * 市场照常能用，只是没有付费商品——所以**这里的每个方法都只服务支付链路**，别把免费商品也用到的
 * 东西放进来（那些属于 `client.ts` / `auth.ts`）。
 *
 * 三条口径（与上游契约一致，改之前先看 `docs/详细设计/28-Agent市场接入设计.md`）：
 * 1. 价格与库存判断**全在上游**：本地再算一遍金额，就有一份会和上游分叉的账。
 * 2. 「买过」只认上游 `GET /api/v1/me/entitlements`（回调入账后落的那行授权），本地不存标记——
 *    退款/撤销只在上游发生，本地缓存会让「退了款还能下」变成常驻漏洞。
 * 3. 下单带 `clientRequestId`：点两下 / 前端重试返回同一张单，不会多一次向微信的下单调用。
 *
 * 账号缺席（老构建 / 剥掉账号子系统）时：`available` 为 false，读操作返回空、写操作报 503，
 * 而不是抛 TypeError——本层的调用方都拿这个结论决定「界面上要不要长付款入口」。
 */
import { MarketError, type MarketClient } from "./client.js";
import type { MarketAccount } from "./auth.js";

/** 订单（契约 §A.4）。金额是**分**，不带币种界面只能猜，所以 `currency` 一起带回来。 */
export interface MarketOrder {
  orderId: number;
  orderNo: string;
  provider: "wechat" | "alipay";
  status: "pending" | "paid" | "closed" | "refunded";
  amountCents: number;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  expiresAt: string | null;
  outTradeNo: string | null;
  items: Array<{ slug: string; title: string; priceCents: number }>;
}

/** 可收款通道（契约 §A.5 `payMethods`）。`wechat` 就地扫码，`alipay` 跳浏览器收款台。 */
export type MarketPayMethod = "wechat" | "alipay";

/**
 * 下单结果。**两个通道形状不同**：微信给二维码 PNG（就地扫），支付宝给本站跳板页地址
 * （由它在浏览器里 POST 到收银台，付完不回软件，靠 `syncOrder` 对齐）。
 */
export interface MarketCreatedOrder {
  order: MarketOrder;
  qr?: { pngBase64: string };
  redirectUrl?: string;
}

/** 作者视角的一笔销售（契约 §A.3）。 */
export interface MarketSalesItem {
  orderNo: string;
  paidAt: string;
  slug: string;
  priceCents: number;
  revenueShareBp: number;
  netCents: number;
}

/**
 * 分成与提款口径（`GET /api/v1/author/summary`）。
 *
 * `payoutEnabled` 全免费期间恒为 `false`：没有订单就没有应付，界面据此只展示口径、
 * 不展示「提现」按钮——画一个点了没反应的按钮比不画更糟。
 */
export interface MarketSalesSummary {
  grossCents: number;
  platformFeeCents: number;
  netCents: number;
  payableCents: number;
  paidOutCents: number;
  shareBp: number;
  payoutMinCents: number;
  nextPayoutDate: string;
  payoutEnabled: boolean;
  note: string;
}

/** 这个市场能收什么钱（`GET /api/v1/market/capabilities`）。界面据此决定购买弹窗长什么样。 */
export interface MarketPayCapabilities {
  wallet: boolean;
  paidPublishing: boolean;
  payMethods?: MarketPayMethod[];
}

export class MarketPay {
  constructor(
    private readonly client: MarketClient,
    private readonly account: MarketAccount | undefined,
  ) {}

  /** 本机有没有账号子系统。没有的话，所有需要登录态的接口都没法做（界面据此不长付款入口）。 */
  get available(): boolean {
    return this.account !== undefined;
  }

  /**
   * 我买过哪些商品（`GET /api/v1/me/entitlements`）。
   *
   * 未登录**返回空集而不是 throw**：界面要能问「我买过什么」这一句，答案可以是「没登录」。
   * 但没账号子系统是另一回事——那是本机构建的问题，得说清楚。
   */
  async entitlements(): Promise<Set<string>> {
    const account = this.requireAccount();
    const token = await account.token().catch(() => null);
    if (!token) return new Set();
    const body = await this.client.request<{ items: Array<{ slug: string }> }>(
      "/api/v1/me/entitlements",
      { headers: await account.authHeaders() },
    );
    return new Set(body.items.map((item) => item.slug));
  }

  /**
   * 这个商品买过没有——**安装那道付费门专用**。
   *
   * 故意**不走 `EntitlementsCache` 的 60 秒缓存**：放行下载是不可逆动作，不能靠一分钟前的答案。
   * 拿不到结论（上游挂了）按没买处理：宁可让人重试一次，也不放行未付费的下载。
   */
  async owns(slug: string): Promise<boolean> {
    const owned = await this.entitlements().catch(() => new Set<string>());
    return owned.has(slug);
  }

  /** 这个市场能收什么钱。拉不到就抛：界面自己决定退回哪种入口。 */
  capabilities(): Promise<MarketPayCapabilities> {
    return this.client.request<MarketPayCapabilities>("/api/v1/market/capabilities");
  }

  /**
   * 下单（`POST /api/v1/orders`）。价格由上游按库里现价算，请求体里没有价格字段可填。
   *
   * `clientRequestId` 挡住「点两下 / 前端重试」造成的重复下单：同一个 id 返回同一张单，
   * 不会多一次向微信的下单调用。`provider` 不传就由上游按优先级挑。
   */
  async createOrder(
    items: string[],
    clientRequestId?: string,
    provider?: MarketPayMethod,
  ): Promise<MarketCreatedOrder> {
    return this.client.request<MarketCreatedOrder>("/api/v1/orders", {
      method: "POST",
      headers: { "content-type": "application/json", ...(await this.signedHeaders()) },
      body: JSON.stringify({
        items: items.map((slug) => ({ slug })),
        ...(clientRequestId ? { clientRequestId } : {}),
        ...(provider ? { provider } : {}),
      }),
    });
  }

  /** 订单详情（轮询用）。 */
  async order(orderId: number): Promise<MarketOrder> {
    const body = await this.client.request<{ order: MarketOrder }>(`/api/v1/orders/${orderId}`, {
      headers: await this.signedHeaders(),
    });
    return body.order;
  }

  /** 主动去微信查一次（回调丢了也能对齐）：只有 pending 单会真的去问微信。 */
  async syncOrder(orderId: number): Promise<MarketOrder> {
    const body = await this.client.request<{ order: MarketOrder }>(`/api/v1/orders/${orderId}/sync`, {
      method: "POST",
      headers: await this.signedHeaders(),
    });
    return body.order;
  }

  /** 销售收入明细（契约 §A.3）。全免费期间上游返回空列表，这里不造数。 */
  myOrders(cursor?: string): Promise<{ items: MarketSalesItem[]; nextCursor: string | null }> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return this.author(`/api/v1/author/orders${query}`);
  }

  /** 分成与提款口径：比例、应付、已提、下次结算日。 */
  mySummary(): Promise<MarketSalesSummary> {
    return this.author("/api/v1/author/summary");
  }

  private async author<T>(pathname: string): Promise<T> {
    return this.client.request<T>(pathname, { headers: await this.signedHeaders() });
  }

  /** 带登录态的请求头：这些接口在上游按 `Authorization` 认人，未登录要当场 401（不是静默匿名）。 */
  private async signedHeaders(): Promise<Record<string, string>> {
    const account = this.requireAccount();
    if (!(await account.session())) throw new MarketError(401, "unauthenticated", "需要先登录市场");
    return account.authHeaders();
  }

  private requireAccount(): MarketAccount {
    if (!this.account) throw new MarketError(503, "market_unavailable", "这个构建没有市场账号子系统");
    return this.account;
  }
}

/**
 * `/api/market/entitlements` 的短缓存（按用户 id 分键）。
 *
 * 界面每打开一次市场就问一次「我买过什么」，而这张清单只在付款成功后**新增**、退款后减少。
 * 以前每次都现问上游（一个 RTT），慢的时候它就是市场页卡顿的一部分。现在缓存 60 秒：
 * - **安装那道付费门不用它**（`MarketPay.owns` 仍然直问上游）：放行下载是不可逆动作，
 *   不能靠 60 秒前的答案；
 * - 付款成功后立即作废（`invalidate`）：否则刚买完的卡片还要等一分钟才变成「安装」。
 *
 * 放在支付层：它缓的只有「买过什么」，剥掉支付就该一起消失。
 */
export class EntitlementsCache {
  private entry: { userId: number; items: Set<string>; expiresAt: number } | null = null;
  constructor(private readonly ttlMs = 60_000) {}

  get(userId: number): Set<string> | null {
    if (!this.entry || this.entry.userId !== userId || this.entry.expiresAt <= Date.now()) return null;
    return this.entry.items;
  }

  set(userId: number, items: Set<string>): void {
    this.entry = { userId, items, expiresAt: Date.now() + this.ttlMs };
  }

  invalidate(): void {
    this.entry = null;
  }
}
