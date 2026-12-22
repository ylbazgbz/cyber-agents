import { describe, expect, it } from "vitest";
import { openabilityOf, OPENABLE_EXTENSIONS } from "../server/open-policy.js";

/**
 * 「用本机程序打开」的边界（用户 2026-12-06）：
 * 「常见的文档类可以直接打开，其他的只能下载」。
 *
 * 这条判定的反面是真的执行一个文件：`/api/local-file/open` 把路径交给 `xdg-open` / `open` /
 * `cmd start`，对 `.docx` 是「打开」，对 `.exe` `.bat` `.desktop` 就是「运行」。所以默认必须是拒绝，
 * 白名单是唯一的例外清单。
 */
describe("openabilityOf — 白名单", () => {
  it("常见文档类可以交给桌面程序", () => {
    for (const name of ["报告.docx", "a.pdf", "b.xlsx", "c.pptx", "d.odt", "e.csv", "f.rtf"]) {
      expect(openabilityOf(`/tmp/${name}`), name).toEqual({ openable: true });
    }
  });

  it("图片与音视频可以（它们本来就是「看一眼」）", () => {
    for (const name of ["a.png", "b.JPG", "c.webp", "d.svg", "e.mp4", "f.mp3", "g.flac"]) {
      expect(openabilityOf(`/tmp/${name}`), name).toEqual({ openable: true });
    }
  });

  it("纯文本与代码可以，但这里判的只是扩展名（真要执行得靠别的通道）", () => {
    for (const name of ["a.md", "b.json", "c.yaml", "d.py", "e.ts", "f.css", "g.log"]) {
      expect(openabilityOf(`/tmp/${name}`), name).toEqual({ openable: true });
    }
  });

  it("会被系统**执行**的一律不开，并给出可说的原因", () => {
    for (const name of ["a.exe", "b.msi", "c.bat", "d.cmd", "e.ps1", "f.vbs", "g.desktop", "h.lnk", "i.jar", "j.AppImage"]) {
      expect(openabilityOf(`/tmp/${name}`), name).toEqual({ openable: false, refusal: "executable" });
    }
  });

  it("认不出的后缀不放行（反面是「我没想到的后缀」）", () => {
    expect(openabilityOf("/tmp/a.qqqzzz")).toEqual({ openable: false, refusal: "unknown-type" });
    expect(openabilityOf("/tmp/没有后缀")).toEqual({ openable: false, refusal: "unknown-type" });
    // 压缩包也不在范围内：在桌面程序里「打开」等于解压一堆东西出来。
    expect(openabilityOf("/tmp/a.zip")).toEqual({ openable: false, refusal: "unknown-type" });
  });

  it("扩展名能骗人、权限位骗不了：带可执行位的不开", () => {
    // 0o755：一个改名成 .txt 的脚本。
    expect(openabilityOf("/tmp/a.txt", 0o100755)).toEqual({ openable: false, refusal: "executable-bit" });
    // 常规 0o644 不受影响。
    expect(openabilityOf("/tmp/a.txt", 0o100644)).toEqual({ openable: true });
  });

  it("只按最后一段后缀判，别被目录名带跑", () => {
    expect(openabilityOf("/tmp/a.exe/报告.docx")).toEqual({ openable: true });
    expect(openabilityOf("/tmp/报告.docx/b.exe")).toEqual({ openable: false, refusal: "executable" });
  });

  it("大小写不敏感（Windows / macOS 上 `.PDF` 很常见）", () => {
    expect(openabilityOf("/tmp/A.PDF")).toEqual({ openable: true });
    expect(openabilityOf("/tmp/A.EXE")).toEqual({ openable: false, refusal: "executable" });
  });

  it("白名单自己不许混进可执行后缀——这是这张表最容易改坏的地方", () => {
    for (const ext of OPENABLE_EXTENSIONS) {
      expect(openabilityOf(`/tmp/x${ext}`), ext).toEqual({ openable: true });
    }
    for (const ext of [".exe", ".bat", ".sh", ".desktop", ".ps1"]) {
      expect(OPENABLE_EXTENSIONS.has(ext), ext).toBe(false);
    }
  });
});
