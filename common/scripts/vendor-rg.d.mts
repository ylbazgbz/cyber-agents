/**
 * 手写声明：`vendor-rg.mjs` 是给 node 打包脚本用的纯 ESM 脚本，仓库 tsconfig 没开 `allowJs`，
 * 所以在这里补类型，让 vitest 用例（TS）也能 import 它。
 *
 * 与 `release-dirs.d.mts` 同一个做法。
 */
export interface RipgrepSpec {
  readonly tarball: string;
  readonly integrity: string;
}

export interface RipgrepTable {
  /** ripgrep 本体版本（`rg --version` 报的那个；NOTICE 与用户可见版本都说这个）。 */
  readonly version: string;
  /** 承载二进制的 npm 包版本（`@vscode/ripgrep-<platform>-<arch>`）。 */
  readonly packageVersion: string;
  readonly upstream: string;
  readonly wrapper: string;
  /** 键 = `${platform}-${arch}`。 */
  readonly packages: Readonly<Record<string, RipgrepSpec>>;
}

export interface VendorRipgrepResult {
  readonly version: string;
  readonly path: string;
  /** 命中已有产物（版本戳对且冒烟通过）而没有重新装配。 */
  readonly cached: boolean;
}

export declare const RIPGREP: RipgrepTable;

/** 随包 rg 二进制的绝对路径（`<root>/vendor/rg/rg`，Windows `rg.exe`）。 */
export declare function bundledRgPath(root?: string): string;
/** 随包 rg 所在目录（`<root>/vendor/rg`）。 */
export declare function bundledRgDir(root?: string): string;

/**
 * 冒烟：二进制必须真能跑，且版本与 {@link RIPGREP}.version 一致；返回实测版本，不合格直接抛错。
 * 装配后的产物与「缓存命中复用的产物」走同一条判据。
 */
export declare function verifyRipgrepBinary(file: string): string;

/**
 * 组装 `vendor/rg/`（二进制 + LICENSE + VERSION）。已存在且版本戳匹配、冒烟通过时直接复用。
 * `from` 指向本机已有的 rg，用于离线/内网构建（版本必须与表一致）。
 */
export declare function vendorRipgrep(options?: { out?: string; from?: string; force?: boolean }): Promise<VendorRipgrepResult>;

/** 随包 rg 的许可文本落点（`vendor/rg/LICENSE.txt`，打包脚本把它并进 NOTICE）。 */
export declare function ripgrepLicenseFile(root: string): string;

/** 供打包脚本打日志用的一句话描述，如 `ripgrep 15.0.0（linux-x64）`。 */
export declare function describeRipgrep(): string;
