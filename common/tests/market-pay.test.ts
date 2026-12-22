import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MarketAccount } from "../engine/market/auth.js";
import { MarketClient, MarketError } from "../engine/market/client.js";
import { EntitlementsCache, MarketPay } from "../engine/market/pay.js";
import { createMarketPayRoutes } from "../server/routes/market-pay.js";
import { GlobalSettingsStore } from "../engine/settings/global.js";

/**
 * 市场**支付层**：订单、已购、作者销量。
 *
 * 用真 HTTP server 冒充 hub：这一层的价值全在「上游怎么回」与「我们怎么映射」之间，
 * 桩掉 fetch 就测不到鉴权头、payload 形状与错误码映射——而这三样正是付钱那条路最容易错的地方。
 */

interface Hit {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

const servers: Array<{ close: () => Promise<void> }> = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** 冒充上游：把每次命中记下来，按路径回固定 JSON。 */
async function upstream(handler?: (hit: Hit) => { status: number; body: unknown } | null) {
  const hits: Hit[] = [];
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      const hit: Hit = {
        method: request.method ?? "GET",
        url: request.url ?? "/",
        headers: Object.fromEntries(Object.entries(request.headers).map(([key, value]) => [key, Array.isArray(value) ? value.join(",") : String(value ?? "")])),
        body: raw,
      };
      hits.push(hit);
      const custom = handler?.(hit);
      const answer = custom ?? { status: 200, body: defaultBody(hit) };
      response.statusCode = answer.status;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  servers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) });
  return { base: `http://127.0.0.1:${port}`, hits };
}

function defaultBody(hit: Hit): unknown {
  const url = hit.url;
  if (url === "/api/v1/market/capabilities") return { wallet: true, paidPublishing: true, payMethods: ["wechat", "alipay"] };
  if (url === "/api/v1/me/entitlements") return { items: [{ slug: "paid-agent" }] };
  if (url.startsWith("/api/v1/author/summary")) {
    return {
      grossCents: 0, platformFeeCents: 0, netCents: 0, payableCents: 0, paidOutCents: 0,
      shareBp: 7000, payoutMinCents: 10000, nextPayoutDate: "2026-12-10",
      payoutEnabled: false, note: "全免费期间不产生订单",
    };
  }
  if (url.startsWith("/api/v1/author/orders")) return { items: [{ orderNo: "A1", paidAt: "2026-11-01", slug: "paid-agent", priceCents: 990, revenueShareBp: 7000, netCents: 693 }], nextCursor: "c2" };
  if (url.startsWith("/api/v1/orders/") && url.endsWith("/sync")) return { order: order(1, "paid") };
  if (url.startsWith("/api/v1/orders/")) return { order: order(1, "pending") };
  if (url === "/api/v1/orders") return { order: order(1, "pending"), qr: { pngBase64: "iVBORw0KGgo=" } };
  return {};
}

function order(id: number, status: string): Record<string, unknown> {
  return {
    orderId: id, orderNo: `N${id}`, provider: "wechat", status, amountCents: 990, currency: "cny",
    createdAt: "2026-11-01T00:00:00Z", paidAt: null, expiresAt: "2026-11-01T00:15:00Z", outTradeNo: null,
    items: [{ slug: "paid-agent", title: "付费智能体", priceCents: 990 }],
  };
}

/** 已登录的账号（token 落在一个临时数据根里，与生产同一份实现）。 */
async function signedIn(base: string): Promise<{ client: MarketClient; account: MarketAccount }> {
  const dir = await mkdtemp(path.join(tmpdir(), "market-pay-"));
  dirs.push(dir);
  const client = new MarketClient({ baseUrl: base, version: "test" });
  const account = new MarketAccount(client, dir, { clientName: "test" });
  // 不真走验证码流程：这里要验的是「带不带 token」，不是登录本身。
  await account["save"]({ token: "tok-1", expiresAt: "2099-01-01T00:00:00Z", user: { id: 7, email: "buyer@test.local", displayName: "买家", createdAt: "2026-01-01" } } as never);
  return { client, account };
}

async function anonymous(base: string): Promise<{ client: MarketClient; account: MarketAccount }> {
  const dir = await mkdtemp(path.join(tmpdir(), "market-pay-"));
  dirs.push(dir);
  const client = new MarketClient({ baseUrl: base, version: "test" });
  return { client, account: new MarketAccount(client, dir, { clientName: "test" }) };
}

describe("市场支付层：订单", () => {
  it("下单带 clientRequestId + provider，且**带登录态**（否则上游按匿名算，付费拿不到令牌）", async () => {
    const { base, hits } = await upstream();
    const { client, account } = await signedIn(base);
    const created = await new MarketPay(client, account).createOrder(["paid-agent"], "req-1", "alipay");
    const hit = hits.find((entry) => entry.url === "/api/v1/orders" && entry.method === "POST")!;
    expect(hit.headers.authorization).toBe("Bearer tok-1");
    expect(JSON.parse(hit.body)).toEqual({ items: [{ slug: "paid-agent" }], clientRequestId: "req-1", provider: "alipay" });
    expect(created.qr?.pngBase64).toBe("iVBORw0KGgo=");
  });

  it("不传 provider 时请求体里就没有这个字段（交给上游按优先级挑，而不是硬塞 wechat）", async () => {
    const { base, hits } = await upstream();
    const { client, account } = await signedIn(base);
    await new MarketPay(client, account).createOrder(["paid-agent"]);
    const hit = hits.find((entry) => entry.url === "/api/v1/orders" && entry.method === "POST")!;
    expect(JSON.parse(hit.body)).toEqual({ items: [{ slug: "paid-agent" }] });
  });

  it("未登录下单当场 401，不会静默换成匿名请求", async () => {
    const { base, hits } = await upstream();
    const { client, account } = await anonymous(base);
    await expect(new MarketPay(client, account).createOrder(["paid-agent"])).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
    expect(hits.filter((hit) => hit.url === "/api/v1/orders")).toHaveLength(0);
  });

  it("查单 / 同步查单都带登录态；同步走 POST", async () => {
    const { base, hits } = await upstream();
    const { client, account } = await signedIn(base);
    const pay = new MarketPay(client, account);
    expect((await pay.order(1)).status).toBe("pending");
    expect((await pay.syncOrder(1)).status).toBe("paid");
    const sync = hits.find((hit) => hit.url === "/api/v1/orders/1/sync")!;
    expect(sync.method).toBe("POST");
    expect(sync.headers.authorization).toBe("Bearer tok-1");
  });

  it("上游的 code/message/fields 原样带到本地错误上（界面要拿它说人话）", async () => {
    const { base } = await upstream((hit) => hit.url === "/api/v1/orders"
      ? { status: 409, body: { error: { code: "already_owned", message: "已经买过了" } } }
      : null);
    const { client, account } = await signedIn(base);
    const failure = await new MarketPay(client, account).createOrder(["paid-agent"]).catch((error) => error);
    expect(failure).toBeInstanceOf(MarketError);
    expect(failure).toMatchObject({ status: 409, code: "already_owned", message: "已经买过了" });
  });
});

describe("市场支付层：已购", () => {
  it("未登录返回空集（界面要能问「我买过什么」，答案可以是「没登录」）", async () => {
    const { base, hits } = await upstream();
    const { client, account } = await anonymous(base);
    expect(await new MarketPay(client, account).entitlements()).toEqual(new Set());
    expect(hits.filter((hit) => hit.url === "/api/v1/me/entitlements")).toHaveLength(0);
  });

  it("登录后按上游清单给集合", async () => {
    const { base } = await upstream();
    const { client, account } = await signedIn(base);
    expect(await new MarketPay(client, account).entitlements()).toEqual(new Set(["paid-agent"]));
  });

  it("`owns` 拿不到结论就 false（宁可让人重试，也不放行未付费的下载）", async () => {
    const { base } = await upstream((hit) => hit.url === "/api/v1/me/entitlements" ? { status: 500, body: { error: { code: "boom", message: "挂了" } } } : null);
    const { client, account } = await signedIn(base);
    const pay = new MarketPay(client, account);
    expect(await pay.owns("paid-agent")).toBe(false);
  });

  it("没有账号子系统：读操作抛 503（本机构建的问题，不能假装「什么都没买」）", async () => {
    const { base } = await upstream();
    const client = new MarketClient({ baseUrl: base });
    const pay = new MarketPay(client, undefined);
    expect(pay.available).toBe(false);
    await expect(pay.entitlements()).rejects.toMatchObject({ status: 503, code: "market_unavailable" });
  });

  it("收款能力：payMethods 原样回来（界面的付款入口靠它）", async () => {
    const { base } = await upstream();
    const { client, account } = await signedIn(base);
    expect(await new MarketPay(client, account).capabilities()).toEqual({ wallet: true, paidPublishing: true, payMethods: ["wechat", "alipay"] });
  });
});

describe("市场支付层：作者销量", () => {
  it("明细带游标、口径带分成（分页断了会让第 201 条起静默消失）", async () => {
    const { base, hits } = await upstream();
    const { client, account } = await signedIn(base);
    const pay = new MarketPay(client, account);
    const sales = await pay.myOrders("c1");
    expect(sales.nextCursor).toBe("c2");
    expect(hits.find((hit) => hit.url === "/api/v1/author/orders?cursor=c1")?.headers.authorization).toBe("Bearer tok-1");
    expect(await pay.mySummary()).toMatchObject({ shareBp: 7000, payoutEnabled: false });
  });
});

describe("支付路由：只依赖支付层", () => {
  async function routes(options: { signed?: boolean; env?: { base: string } } = {}) {
    const env = options.env ?? await upstream();
    const { client, account } = options.signed === false ? await anonymous(env.base) : await signedIn(env.base);
    const dir = await mkdtemp(path.join(tmpdir(), "market-pay-routes-"));
    dirs.push(dir);
    const globalSettings = new GlobalSettingsStore(dir);
    const list = createMarketPayRoutes({ market: client, marketAccount: account, marketPay: new MarketPay(client, account), globalSettings });
    const call = async (method: string, target: string, body?: unknown) => {
      const pathname = target.split("?")[0]!;
      const route = list.find((candidate) => candidate.method === method && new RegExp(`^${candidate.path.replace(/:[^/]+/g, "[^/]+")}$`).test(pathname));
      if (!route) throw new Error(`no route ${method} ${target}`);
      const params: Record<string, string> = {};
      const match = /^\/api\/market\/orders\/([^/]+)/.exec(pathname);
      if (match) params.id = match[1]!;
      const request = Object.assign(
        (await import("node:stream")).Readable.from([Buffer.from(JSON.stringify(body ?? {}))]),
        { headers: { "content-type": "application/json" } as Record<string, string> },
      );
      return await route.handler({ request, url: new URL(`http://localhost${target}`), params } as never, undefined as never);
    };
    return { call, globalSettings, paths: list.map((route) => `${route.method} ${route.path}`) };
  }

  it("注册的路径就是支付那六条（不多不少：剥掉付费时删这个文件即可）", async () => {
    const { paths } = await routes();
    expect(paths.sort()).toEqual([
      "GET /api/market/author/sales",
      "GET /api/market/capabilities",
      "GET /api/market/entitlements",
      "GET /api/market/orders/:id",
      "POST /api/market/orders",
      "POST /api/market/orders/:id/sync",
    ].sort());
  });

  it("entitlements 缓存 60 秒：第二次不再问上游；付款同步后立即失效", async () => {
    const env = await upstream();
    const { call } = await routes({ env });
    const asked = () => env.hits.filter((hit) => hit.url === "/api/v1/me/entitlements").length;
    expect(await call("GET", "/api/market/entitlements")).toMatchObject({ items: ["paid-agent"] });
    expect(asked()).toBe(1);
    expect(await call("GET", "/api/market/entitlements")).toMatchObject({ items: ["paid-agent"], cached: true });
    expect(asked()).toBe(1);
    // 付完款：清单必然变了，缓存必须立刻作废，否则刚买完的卡片还要等一分钟才是「安装」。
    await call("POST", "/api/market/orders/1/sync");
    await call("GET", "/api/market/entitlements");
    expect(asked()).toBe(2);
  });

  it("entitlements 上游失败：不写缓存、也不假装「什么都没买」", async () => {
    let fails = true;
    const env = await upstream((hit) => {
      if (hit.url === "/api/v1/me/entitlements" && fails) { fails = false; return { status: 500, body: { error: { code: "boom", message: "挂了" } } }; }
      return null;
    });
    const { call } = await routes({ env });
    expect(await call("GET", "/api/market/entitlements")).toMatchObject({ items: [], unverified: true });
    expect(await call("GET", "/api/market/entitlements")).toMatchObject({ items: ["paid-agent"] });
  });

  it("市场关着：能力的查问 403（「关掉市场 = 平台不再出去网」不分层）", async () => {
    const { call, globalSettings } = await routes();
    await globalSettings.save({ ...globalSettings.read(), market: { enabled: false } });
    await expect(call("GET", "/api/market/capabilities")).rejects.toMatchObject({ status: 403, code: "market_disabled" });
  });

  it("下单参数校验：空 items / 超过 20 个都当场 400，不打上游", async () => {
    const env = await upstream();
    const { call } = await routes({ env });
    await expect(call("POST", "/api/market/orders", { items: [] })).rejects.toMatchObject({ status: 400, code: "market_bad_request" });
    await expect(call("POST", "/api/market/orders", { items: Array.from({ length: 21 }, (_, index) => `s${index}`) })).rejects.toMatchObject({ status: 400 });
    expect(env.hits.filter((hit) => hit.url === "/api/v1/orders")).toHaveLength(0);
  });

  it("订单号不是正整数：400，不打上游", async () => {
    const env = await upstream();
    const { call } = await routes({ env });
    await expect(call("GET", "/api/market/orders/abc")).rejects.toMatchObject({ status: 400, code: "market_bad_request" });
    expect(env.hits.filter((hit) => hit.url.startsWith("/api/v1/orders"))).toHaveLength(0);
  });

  it("没接支付层时整组路由不注册（这就是社区版的形状）", async () => {
    const env = await upstream();
    const { client } = await signedIn(env.base);
    expect(createMarketPayRoutes({ market: client })).toEqual([]);
  });
});

describe("EntitlementsCache", () => {
  it("按用户分键、过期即失效、作废后立刻重新问", () => {
    const cache = new EntitlementsCache(10);
    cache.set(1, new Set(["a"]));
    expect(cache.get(1)).toEqual(new Set(["a"]));
    // 换个用户读不到前一个人的清单（否则会把别人的「已购」算到自己头上）。
    expect(cache.get(2)).toBeNull();
    cache.invalidate();
    expect(cache.get(1)).toBeNull();
  });
});
