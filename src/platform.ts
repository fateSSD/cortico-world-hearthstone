/**
 * 平台差异集中在这里。
 *
 * 上游 0.4.2 是 Windows-only 的：默认安装目录是 `C:\Program Files (x86)\Hearthstone`、
 * 日志配置在 `%LOCALAPPDATA%`、播放器进程靠 `tasklist` 看。这些位置在 macOS 上全都不一样。
 *
 * 这里只做三件事，别的什么都不碰：
 *
 * 1. **把平台判断收成一层函数。** 其它模块不许再自己写 `process.platform === ...`，
 *    改平台就改这一个文件。
 * 2. **平台参数可注入。** 每个函数第一个参数默认 `process.platform`，路径按「传入的平台」
 *    用 `path.win32` / `path.posix` 拼，**不按跑测试的机器**拼 —— 所以同一份断言能在 mac 上
 *    验 Windows 的路径序列。
 * 3. **只依赖 node 内置。** 不 import `cortico/*`（宿主才有的裸模块名），
 *    这样 `node src/platform.ts` 这种直跑（Node 24 原生 strip types）能解析成功，
 *    平台逻辑可以脱离宿主单独测。
 *
 * ## 证据与待验证项
 *
 * - **Windows 一栏是上游 0.4.2 的原文**，一个字节都没改：默认 5 条安装目录、
 *   `%LOCALAPPDATA%\Blizzard\Hearthstone\log.config`、`tasklist /NH /FO CSV` 的进程口径。
 *   Windows 行为等价是硬要求，改这里之前先看平台断言的期望序列。
 * - **macOS 的 log.config 路径已真机验证**（2026-11-12 真机验证：Mac / Coopani 0.2.16 / 炉石 37.0.0.0）：
 *   就是 `~/Library/Preferences/Blizzard/Hearthstone/log.config`，炉石确实读它 ——
 *   扩展真机启动时已经实际写入成功（A/B 对照：偏好目录那份生效，安装目录那份不生效）。
 *   设置页 `worlds.hearthstone.logPath` 的覆盖机制仍然保留（换机器/换路径时能自救）。
 * - **macOS 的 client.config 只在安装目录**（`/Applications/Hearthstone/client.config`），
 *   已由四轮 A/B 真机矩阵证明（2026-11-12：Mac / Coopani 0.2.16 / 炉石 37.0.0.0）：偏好目录那份**不被读取** ——
 *   放进偏好目录，炉石的 `Failed to load config file` 依旧出现；放回安装目录才消失。
 *   所以 macOS 的候选**只有安装目录一条**（`installDir` 为空时回落 `/Applications/Hearthstone`）。
 */
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

/**
 * 平台标识。
 *
 * 只分三档处理：`win32` 走上游原逻辑，`darwin` 走 mac 分支，其余（linux 等）按 POSIX 兜底
 * 但默认安装目录为空 —— 没在那些平台上验证过，不假装支持。
 */
export type Platform = 'win32' | 'darwin' | (string & {});

/** 平台参数注入点：默认全取当前进程，测试时可整组替换。 */
export interface PlatformContext {
  platform?: Platform;
  home?: string;
  execPath?: string;
  env?: Record<string, string | undefined>;
}

/** 取该平台对应的 path 实现：按「传入的平台」拼，不按跑代码的机器。 */
const pathOf = (platform: Platform) => (platform === 'win32' ? win32 : posix);

/** Windows 上游默认的 5 条安装目录，原样保留。 */
const WIN_INSTALL_DIRS: readonly string[] = [
  'C:\\Program Files (x86)\\Hearthstone',
  'C:\\Program Files\\Hearthstone',
  'D:\\Hearthstone',
  'D:\\Program Files (x86)\\Hearthstone',
  'E:\\Hearthstone',
];

/**
 * 找不到日志时的默认安装位置。
 *
 * - win32：上游那 5 条，逐字节不变。
 * - darwin：炉石在 mac 上装成 `/Applications/Hearthstone`（`Hearthstone.app` 与 `Logs/`
 *   都在这个目录下），用户目录安装的再补一条 `~/Applications/Hearthstone`。
 */
export function defaultInstallDirs(platform: Platform = process.platform, home: string = homedir()): string[] {
  if (platform === 'win32') return [...WIN_INSTALL_DIRS];
  if (platform === 'darwin') {
    const P = pathOf(platform);
    return [
      '/Applications/Hearthstone',
      P.join(home, 'Applications', 'Hearthstone'),
    ];
  }
  return [];
}

/**
 * 炉石的日志配置（`log.config`）位置。和游戏安装目录无关，在用户目录。
 *
 * - win32：`%LOCALAPPDATA%\Blizzard\Hearthstone\log.config`（上游原逻辑，含
 *   `LOCALAPPDATA` 缺失时回落 `~/AppData/Local`）。
 * - darwin：`~/Library/Preferences/Blizzard/Hearthstone/log.config` —— **已真机验证**
 *   （2026-11-12 真机验证：Mac / Coopani 0.2.16 / 炉石 37.0.0.0）：扩展在真机启动时已经把 `[Power]` 段写进这个文件并生效。
 *   设置页的 `logPath` 仍然能覆盖（`resolvePowerLog` 优先取手动路径），换路径时能自救。
 */
export function logConfigPath(
  platform: Platform = process.platform,
  home: string = homedir(),
  env: Record<string, string | undefined> = process.env,
): string {
  const P = pathOf(platform);
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? P.join(home, 'AppData', 'Local');
    return P.join(local, 'Blizzard', 'Hearthstone', 'log.config');
  }
  return P.join(home, 'Library', 'Preferences', 'Blizzard', 'Hearthstone', 'log.config');
}

/**
 * `client.config` 的候选路径。
 *
 * `client.config` 是炉石自己的配置（日志 10MB 上限 `[Log] FileSizeLimit.Int` 写在里面）。
 * **两个平台都只有安装目录一条**：
 *
 * - win32：上游原逻辑，`安装目录/client.config`。
 * - darwin：`/Applications/Hearthstone/client.config`。这里曾经放过「偏好目录优先」的推断，
 *   2026-11-12 四轮 A/B 真机矩阵把它推翻了（Mac / Coopani 0.2.16 / 炉石 37.0.0.0）：
 *   偏好目录那份**炉石根本不读**（放进去 `Failed to load config file` 照旧出现，放回安装目录才消失）。
 *   所以候选只留安装目录；`installDir` 为空（没定位到日志）时回落 `/Applications/Hearthstone`。
 *
 * `home` 参数保留在签名里（调用方与测试统一传），当前两个平台都只用安装目录。
 */
export function clientConfigCandidates(
  installDir: string,
  platform: Platform = process.platform,
  home: string = homedir(),
): string[] {
  const P = pathOf(platform);
  if (platform === 'win32') return [P.join(installDir, 'client.config')];
  if (platform === 'darwin') {
    const dir = installDir.trim() ? installDir : '/Applications/Hearthstone';
    return [P.join(dir, 'client.config')];
  }
  return installDir.trim() ? [P.join(installDir, 'client.config')] : [];
}

/**
 * 「听歌时让路」要看哪些进程。
 *
 * - win32：上游口径，带 `.exe`（`tasklist /FO CSV` 的输出里就是带后缀的）。
 * - darwin：`ps -Ao comm=` 给的是可执行文件的完整路径，末段是不带后缀的进程名。
 *   这两个名字**还没在真机验证过**（本机没装这两个播放器）—— 名字对不上时表现为
 *   「听歌时不安静」，不会误伤别处，所以按名字匹配就够，别去按 bundle id。
 */
export function peerProcessNames(platform: Platform = process.platform): string[] {
  return platform === 'win32' ? ['QQMusic.exe', 'cloudmusic.exe'] : ['QQMusic', 'NeteaseMusic'];
}

/** 列进程要跑什么命令。win32 是 `tasklist`，其它平台是系统自带的 `/bin/ps`。 */
export function peerProbeCommand(platform: Platform = process.platform): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'tasklist', args: ['/NH', '/FO', 'CSV'] };
  return { command: '/bin/ps', args: ['-Ao', 'comm='] };
}

/**
 * 在进程列表输出里找名单里的进程。
 *
 * - win32：`tasklist /FO CSV` 一行一个进程，形如 `"QQMusic.exe","1234","Console",...`，
 *   所以按**带引号的名字**匹配（防止 `foo.exe` 里命中 `oo.exe` 这类子串）。逐字节沿用上游逻辑。
 * - darwin：`ps -Ao comm=` 每行一个完整路径，取末段比。同时容忍 `X.app` 与
 *   `X Helper` 这类派生进程名。
 */
export function matchesPeerNames(stdout: string, names: readonly string[], platform: Platform = process.platform): boolean {
  if (platform === 'win32') {
    const lower = stdout.toLowerCase();
    return names.some((name) => lower.includes(`"${name.toLowerCase()}"`));
  }
  const wanted = names.map((n) => n.toLowerCase());
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean)
    .some((line) => {
      const base = line.slice(line.lastIndexOf('/') + 1);
      return wanted.some((w) => base === w || base === `${w}.app` || base.startsWith(`${w} `));
    });
}

/**
 * 「没找到 Power.log」时给使用者的一句怎么开日志。
 *
 * 路径按平台说：Windows 是 `%LOCALAPPDATA%\...`，mac 是 `~/Library/Preferences/...`。
 */
export function logSetupHint(platform: Platform = process.platform, home: string = homedir()): string {
  if (platform === 'win32') {
    return '要让桌宠读得到对局,得先打开炉石的日志:在 %LOCALAPPDATA%\\Blizzard\\Hearthstone\\log.config 里写 [Power] 段(LogLevel=1、FilePrinting=true、Verbose=true),然后重启炉石。装到别的盘的话,在设置里填一下「炉石安装目录」。';
  }
  return `要让桌宠读得到对局,得先打开炉石的日志:在 ${logConfigPath(platform, home)} 里写 [Power] 段(LogLevel=1、FilePrinting=true、Verbose=true),然后重启炉石。装在别的位置的话,在设置里填一下「炉石安装目录」。`;
}
