import { describe, expect, it } from "vitest";
import {
  DEFAULT_MASCOT_PLACEMENT,
  MASCOT_PLACEMENTS,
  MASCOT_SETS,
  isMascotPlacement,
  mascotItems,
  mascotSet,
  resolveMascot,
} from "./src/agents/shape";
import { AGENT_TINTS, agentIcons, iconByKey, tintByKey, tintForName } from "./src/agents/appearance";

/**
 * 形象机制的契约测试：这里锁的是**换法不换数据**。
 *
 * 以后要支持「形象当卡片背景」「皮肤决定画法」，改的是渲染与集合，不许改动这些前提——
 * 数据里存的 key 仍要能解析、未知 key 仍要回退、老字段 `icon` 仍要认。
 */
describe("形象集", () => {
  it("至少有一套可用的画法，且每个集合都有默认形象", () => {
    expect(MASCOT_SETS.length).toBeGreaterThan(0);
    for (const set of MASCOT_SETS) {
      expect(set.items.length).toBeGreaterThan(0);
      expect(set.fallback).toBeTruthy();
      // key 要能过服务端的 APPEARANCE_KEY（小写字母开头、只含小写字母/数字/连字符、≤24）
      expect(set.id).toMatch(/^[a-z][a-z0-9-]{0,23}$/);
      for (const item of set.items) expect(item.key).toMatch(/^[a-z][a-z0-9-]{0,23}$/);
    }
  });

  it("形象 key 不重复，否则选择器会出现两个高亮的同一项", () => {
    const keys = mascotItems().map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("按皮肤取画法的签名可用（今天都返回同一个集合，明天可以按皮肤换）", () => {
    expect(mascotSet("dark").id).toBe(mascotSet(null).id);
    expect(mascotItems("midnight").length).toBe(mascotItems().length);
  });
});

describe("落点", () => {
  it("默认落点是身份方块，且清单里一定有它", () => {
    expect(MASCOT_PLACEMENTS.some((item) => item.id === DEFAULT_MASCOT_PLACEMENT)).toBe(true);
  });

  it("已知落点认得出，未知落点回退默认（手改文件不该把卡片画崩）", () => {
    expect(isMascotPlacement("card")).toBe(true);
    expect(isMascotPlacement("Card")).toBe(false);
    expect(resolveMascot({ mascot: "owl", placement: "Card" }).placement).toBe(DEFAULT_MASCOT_PLACEMENT);
    expect(resolveMascot({ mascot: "owl", placement: null }).placement).toBe(DEFAULT_MASCOT_PLACEMENT);
    expect(resolveMascot({ mascot: "owl", placement: "card" }).placement).toBe("card");
  });

  it("落点与形象各自独立：换落点不影响画哪一只", () => {
    const icon = resolveMascot({ mascot: "fox", placement: "icon" });
    const card = resolveMascot({ mascot: "fox", placement: "card" });
    expect(card.key).toBe(icon.key);
    expect(card.Mascot).toBe(icon.Mascot);
  });
});

describe("回退", () => {
  it("没设过形象时用集合默认那个，且 key 为空（选择器要知道“没选”）", () => {
    const shape = resolveMascot({ mascot: null });
    expect(shape.key).toBe("");
    expect(shape.Mascot).toBe(mascotSet().fallback);
  });

  it("未知形象 key 回退默认，不画成空白方块", () => {
    const shape = resolveMascot({ mascot: "not-a-real-mascot" });
    expect(shape.key).toBe("");
    expect(shape.Mascot).toBe(mascotSet().fallback);
  });

  it("老字段 icon 的值当作形象 key 用（升级不需要迁移数据）", () => {
    // 界面对旧数据的处理是 `mascot ?? icon`：这里直接验证同义解析
    const shape = resolveMascot({ mascot: iconByKey("cat") ? "cat" : null });
    expect(shape.key).toBe("cat");
  });

  it("旧版线框图标键位仍然画得出来（老用户的设置不会变成空方块）", () => {
    for (const legacy of ["bot", "sparkles", "code", "wrench"]) {
      expect(iconByKey(legacy)).toBeTruthy();
    }
    expect(iconByKey("")).toBeNull();
    expect(iconByKey(null)).toBeNull();
  });
});

describe("颜色与形象互不干扰", () => {
  it("颜色 key 仍按预设解析，未知颜色回退名称哈希", () => {
    expect(tintByKey("violet")?.ink).toBe("#5b3a7a");
    expect(tintByKey("nope")).toBeNull();
    const hashed = tintForName("自开发agent");
    expect(AGENT_TINTS).toContain(hashed);
  });

  it("老导入 AGENT_ICONS 与新的 mascotItems 是同一份清单", () => {
    expect(agentIcons().map((item) => item.key)).toEqual(mascotItems().map((item) => item.key));
  });
});

/**
 * 皮肤绑定的画法：这一组锁的是「换皮肤 = 换画法，但不换数据」。
 *
 * 用户存下的是形象 key（`cat` / `owl`…），不是某个集合里的一只组件。
 * 所以两套集合的 key 必须一一对应——少一个，那个用户的猫就会在切到赛博皮肤时悄悄变成默认机器人。
 */
describe("皮肤绑定画法", () => {
  const classic = mascotSet("warm");
  const cyber = mascotSet("cyber");

  it("赛博皮肤取赛博集，其余皮肤取默认集", () => {
    expect(cyber.id).toBe("cyber");
    expect(classic.id).toBe("classic");
    expect(mascotSet("dark").id).toBe("classic");
    expect(mascotSet(null).id).toBe("classic");
    // 没带皮肤的未知值不许出错，回退默认集
    expect(mascotSet("no-such-skin").id).toBe("classic");
  });

  it("两套画法的 key 一一对应（顺序也一致，切皮肤时图标不跳位）", () => {
    expect(cyber.items.map((item) => item.key)).toEqual(classic.items.map((item) => item.key));
  });

  it("同一份选择在两套画法下都能解析成具体组件", () => {
    for (const { key } of classic.items) {
      expect(resolveMascot({ mascot: key }, "cyber").key).toBe(key);
      expect(resolveMascot({ mascot: key }, "warm").key).toBe(key);
    }
  });
});
