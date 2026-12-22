import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownToLine, ChevronDown, Wrench } from "lucide-react";
import { api } from "../api";
import { useT } from "../i18n/locale";
import "./job-tail.css";

/**
 * 抽屉里的「活日志」：这条后台任务 / 子代理现在在干什么（用户 2026-12-03：
 * 「抽屉显示动态日志」）。
 *
 * 三条硬约束：
 *
 * 1. **只贴新增的那一小段**。服务端给 `cursor`，这里原样带回去；一次拿一屏（服务端封顶 400 条），
 *    不整份重读——一个跑了半小时的构建，日志能有几 MB。
 * 2. **不抢滚动条**。默认跟随到底；用户一旦自己往上滑就停下并给一颗「回到底部」，不再把他拽走
 *    （边跑边看的人最常见的抱怨就是「刚要读一行就被弹走了」）。
 * 3. **只在看得见的时候问**。页面隐藏、抽屉关掉都停——一份活日志不值得让后台标签页每 2 秒发一次请求。
 *
 * 终态（`done`）立刻停轮询：跑完了就不该继续问，也让「已结束 · 退出码 N」停在那儿不动。
 */

/** 轮询节奏：比后台角标（5s）密一点，这是用户正盯着看的一屏。 */
const POLL_MS = 2000;
/** 超过这个数就裁掉最前面的：聊天场景里没人在抽屉里往回翻几百屏。 */
const MAX_ROWS = 1200;

interface Row {
  key: number;
  t: "say" | "think" | "tool" | "line";
  text: string;
  tool?: string;
  error?: boolean;
}

export function JobTail({ jobId, agent }: { jobId: string; agent: string }) {
  const t = useT();
  const [rows, setRows] = useState<Row[]>([]);
  const [follow, setFollow] = useState(true);
  const [state, setState] = useState<{ phase?: string; done?: boolean; exitCode?: number; detail?: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [missing, setMissing] = useState(false);
  const cursor = useRef<string>("");
  /** 上次服务端说「还有没读到的」：下一轮别再等 2 秒，立刻接着追。 */
  const more = useRef(false);
  const seq = useRef(0);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  followRef.current = follow;

  const load = useCallback(async (): Promise<boolean> => {
    try {
      const tail = await api.jobs.tail(jobId, cursor.current, agent);
      cursor.current = tail.cursor;
      if (tail.reset) {
        // 文件被整份重写（转后台的任务收尾时会 rewrite）：清屏重放，不把两截拼成乱码。
        seq.current = 0;
        setRows(tail.chunks.map((chunk) => ({ key: (seq.current += 1), ...chunk })));
      } else if (tail.chunks.length > 0) {
        setRows((previous) => {
          const next = [...previous, ...tail.chunks.map((chunk) => ({ key: (seq.current += 1), ...chunk }))];
          return next.length > MAX_ROWS ? next.slice(next.length - MAX_ROWS) : next;
        });
      }
      setState({ phase: tail.phase, done: tail.done, exitCode: tail.exitCode, detail: tail.detail });
      more.current = tail.hasMore === true;
      setMissing(false);
      setFailed(false);
      return tail.done === true;
    } catch (error) {
      const status = (error as { status?: number }).status;
      // 404 = 登记已被保留期清掉；400 = 这条任务本来就没有日志（纯等待型）。两句不同的话。
      if (status === 404) setMissing(true);
      else setFailed(true);
      return true;
    }
  }, [jobId, agent]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const tick = async (): Promise<void> => {
      if (cancelled) return;
      if (document.visibilityState !== "hidden") {
        const done = await load();
        if (cancelled) return;
        if (done) return;
      }
      timer = window.setTimeout(() => void tick(), more.current ? 0 : POLL_MS);
    };
    void tick();
    // 从后台切回来补一次：隐藏期间不发请求，那段时间长了多少行只有这一次能拿到。
    const onVisible = (): void => { if (document.visibilityState === "visible" && !cancelled) void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelled = true; if (timer) window.clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  // 跟随：只有用户本来就在底部时才自动滚；滚轮一往上就撤掉跟随，并给一颗回到底部。
  useEffect(() => {
    if (!followRef.current) return;
    const box = boxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [rows]);

  const onScroll = (): void => {
    const box = boxRef.current;
    if (!box) return;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    setFollow(atBottom);
  };

  const toBottom = (): void => {
    const box = boxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
    setFollow(true);
  };

  const status = state?.done
    ? `${t("jobs.tail.done")}${typeof state.exitCode === "number" ? ` · ${t("jobs.tail.exit", { code: state.exitCode })}` : ""}`
    : t("jobs.tail.running");

  return (
    <div className="job-tail">
      <div className="job-tail-head">
        <span className={`job-tail-status${state?.done ? " is-done" : ""}`}>
          {missing ? t("jobs.tail.missing") : failed ? t("jobs.tail.failed") : status}
        </span>
        {!follow && (
          <button type="button" className="job-tail-follow" onClick={toBottom}>
            <ArrowDownToLine size={13} /> {t("jobs.tail.follow")}
          </button>
        )}
      </div>
      {state?.detail && state.done ? <div className="job-tail-note">{state.detail}</div> : null}
      <div className="job-tail-body" ref={boxRef} onScroll={onScroll}>
        {rows.length === 0 ? (
          <div className="job-tail-empty">{missing ? t("jobs.tail.missing") : failed ? t("jobs.tail.failed") : t("jobs.tail.empty")}</div>
        ) : (
          rows.map((row) => <TailRow key={row.key} row={row} />)
        )}
      </div>
    </div>
  );
}

function TailRow({ row }: { row: Row }) {
  const [open, setOpen] = useState(false);
  if (row.t === "line") return <div className="job-tail-line">{row.text}</div>;
  if (row.t === "think") return <div className="job-tail-think">{row.text}</div>;
  if (row.t === "say") return <div className="job-tail-say">{row.text}</div>;
  return (
    <div className={`job-tail-tool${row.error ? " is-error" : ""}`}>
      <button type="button" className="job-tail-tool-head" onClick={() => setOpen((value) => !value)}>
        <Wrench size={12} aria-hidden="true" />
        <code className="job-tail-tool-name">{row.tool ?? "tool"}</code>
        {!open && <span className="job-tail-tool-brief">{firstLine(row.text)}</span>}
        <ChevronDown size={12} className={`job-tail-chevron${open ? " open" : ""}`} aria-hidden="true" />
      </button>
      {open && <pre className="job-tail-tool-body">{row.text}</pre>}
    </div>
  );
}

function firstLine(text: string): string {
  const line = text.split("\n").find((item) => item.trim()) ?? "";
  return line.length > 120 ? `${line.slice(0, 120)}…` : line;
}
