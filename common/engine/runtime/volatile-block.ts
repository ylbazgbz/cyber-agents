import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * 每轮会变的那部分内容（时钟行、任务现场包）注入到**本轮用户消息**里，而不进系统提示。
 *
 * 为什么必须这样（2026-12-08 实测）：
 *
 * 前缀缓存匹配的是「从请求第一个 token 起的最长公共前缀」。系统提示是请求的第一条消息，所以系统提示
 * 里只要有**任何一个字节**每轮变化，缓存就在那里断开——它后面那 260K 的历史消息虽然一个字都没改，也
 * 全部无法命中。实测抓到的一份会话：11 次连续请求，系统提示每次都要重算，历史全部白付。
 *
 * 原来的做法是「稳定块在前、易变段在后」，那只解决了**系统提示内部**的顺序，没解决「易变段根本不该
 * 在系统提示里」这件事。现场包带采集时间、
 * 时钟行每分钟变——三者任意一个变，整段缓存就作废。
 *
 * 改成注入用户消息后：
 *   · 系统提示整轮一字不变 → 稳定块 + **全部历史** 都能命中缓存；
 *   · 易变内容只出现在「本轮新增的那条消息」里，而那条消息本来就不在缓存里，等于零额外成本。
 */

/**
 * 把 `text` 接到请求里**最后一条 user 消息的末尾**。
 *
 * 位置为什么必须在末尾（2026-12-08 抓包实测，这是本函数唯一的理由）：
 *
 * 这条消息是本轮用户的话，它**后面还跟着本轮的一串工具结果**（实测一次请求：注入点之后还有 10~14 条
 * 消息、3.4~4.3K 字符）。前缀缓存是「从第一个 token 起的最长公共前缀」，注入内容一变，从它那里断开，
 * 后面的工具结果就全部重新 prefill。
 *
 * 而这条消息是**一进历史就定形**的：Pi 在消息写入会话时就固定了内容，之后再也改不了。所以注入点越靠
 * 前，被它挡在缓存外面的后续内容越多：
 *   · 接在开头 → 注入点在 msg 最前，后面整串工具结果都在它后面
 *   · 接在末尾 → 注入点紧跟用户原话之后；本轮后续工具结果仍然在它后面，但至少用户原话不进重算区间，
 *     且这段文本与「本轮新增内容」天然挨在一起，不会把上一轮已缓存的内容切碎
 *
 * 并且本轮注入文本已在 `createVolatileBlockExtension` 里按轮冻结（见那里注释），一轮之内不再变化——
 * 一进历史就定形也不再是问题。
 *
 * 为什么不是新增一条消息：新增消息会改变消息数量与顺序，并且在「用户的话在最后」这个既有约定上再压
 * 一层；接在最后一条 user 消息的末尾，既保住了「用户原话」完整，又不会在 transcript 里留痕
 * （这里改的是**发给模型的请求体**，`agent.state.messages` 一个字不动）。
 *
 * 为什么返回新对象而不是原地改：重试时同一次请求的 payload 可能被再次变换，原地改会让同一段内容叠
 * 加两三份。
 */
export function injectVolatile(payload: unknown, text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return payload;
  const body = payload as { messages?: Array<{ role?: string; content?: unknown }> } | null;
  if (!body || !Array.isArray(body.messages)) return payload;
  for (let at = body.messages.length - 1; at >= 0; at -= 1) {
    const message = body.messages[at];
    if (message?.role !== "user") continue;
    const content = message.content;
    const next =
      typeof content === "string"
        ? `${content}\n\n${trimmed}`
        : Array.isArray(content)
          ? [...content, { type: "text", text: trimmed }]
          : content;
    const messages = body.messages.slice();
    messages[at] = { ...message, content: next };
    return { ...body, messages };
  }
  return payload;
}

export interface VolatileBlockOptions {
  /**
   * 每轮开始时先清空上一轮的残留（现场包是 push 进同一个数组的）。
   *
   * 不清就会跨轮累积：第 2 轮的请求里会同时带第 1 轮和第 2 轮的现场包，越跑越长。
   * 本扩展注册在最前，所以这里清完，后面各扩展的 `before_agent_start` 才写本轮内容。
   */
  begin?: () => void;
  /** 允许返回空串（这一轮没有要追加的东西）：空则不动请求体。 */
  read: () => string | Promise<string>;
}

/**
 * 把每轮会变的内容挂到 `before_provider_request` 上。
 *
 * 为什么不是 `before_agent_start` 的 `message` 返回值：那会作为一条 custom 消息**永久写进历史**
 * （`agent-session.js` 的 `appendCustomMessageEntry`），正是我们要避免的累积。`before_provider_request`
 * 拿到的是一次性的请求体，改它不留痕。
 */
export function createVolatileBlockExtension(options: VolatileBlockOptions): (pi: ExtensionAPI) => void {
  return (pi: ExtensionAPI): void => {
    // 只在用户发起的回合注入：平台内部通知（后台任务回来、定时哨兵）不需要现场包。
    let active = false;
    /**
     * 本轮**冻结**下来的那段文本，一轮只算一次。
     *
     * 为什么必须冻结（2026-12-08 实测）：这段是拼在「最后一条 user 消息」开头的，而那条消息通常位于
     * 历史**中段**（它后面还有本回合的一串工具结果）。一分钟里一轮通常要发好几次模型请求，时钟行从
     * `12:22` 走到 `12:23` 时，这条消息的正文就变了——缓存从那里断开，它后面 17K~22K 的工具结果
     * 全部重新 prefill。抓包证据：同一回合 8 次连续请求里，只有第一次与前几次逐字相同，跨分钟那几次
     * 全部整段重算。
     *
     * 冻结在一轮开始时刻取：这一轮里用户看到的钟点本来就该是同一个，跨轮之间它照旧每轮更新。
     */
    let frozen: string | undefined;
    pi.on("before_agent_start", (event) => {
      active = event.messageType === "user";
      frozen = undefined;
      options.begin?.();
      return undefined;
    });
    pi.on("before_provider_request", async (event) => {
      if (!active) return undefined;
      if (frozen === undefined) frozen = (await options.read()).trim();
      return frozen ? injectVolatile(event.payload, frozen) : undefined;
    });
  };
}
