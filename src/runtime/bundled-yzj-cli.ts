import { accessSync, constants, copyFileSync, chmodSync, lstatSync, linkSync, mkdirSync, realpathSync, rmSync, statSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter as pathDelimiter, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getConfigDir } from './connector-paths.js';

interface YzjCliOptions {
  configDir?: string;
  packageRoot?: string;
  platform?: NodeJS.Platform;
  arch?: string;
}

export interface BundledYzjCli {
  binaryPath: string;
  binDir: string;
}

function regularFile(path: string): boolean {
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) throw new Error(`yzj-cli: 拒绝符号链接 ${path}`);
    if (!info.isFile()) throw new Error(`yzj-cli: 不是普通文件 ${path}`);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function managedYzjCli(options: YzjCliOptions = {}): BundledYzjCli {
  const platform = options.platform ?? process.platform;
  const binDir = resolve(options.configDir ?? getConfigDir(), 'tools', 'yzj-cli', `${platform}-${options.arch ?? process.arch}`);
  return {binDir,binaryPath:join(binDir,platform === 'win32' ? 'yzj-cli.exe' : 'yzj-cli')};
}

export function verifiedBundledYzjCliOnPath(pathValue:string,cwd:string,options:YzjCliOptions={}){
 if(process.platform==='win32'||!pathValue)return;
 try{
  const cli=managedYzjCli(options);
  if(!regularFile(cli.binaryPath)||realpathSync(cli.binaryPath)!==cli.binaryPath)return;
  for(const directory of pathValue.split(pathDelimiter)){
   const candidate=resolve(cwd,directory,'yzj-cli');
   try{
    if(!statSync(candidate).isFile())continue;
    accessSync(candidate,constants.X_OK);
   }catch(error){
    if(['ENOENT','ENOTDIR','EACCES'].includes((error as NodeJS.ErrnoException).code??''))continue;
    return;
   }
   const actual=realpathSync(candidate);
   return actual===cli.binaryPath?cli.binaryPath:undefined;
  }
 }catch{return;}
}

/** Seed once. The native CLI updates this user copy, never the signed app or npm package. */
export function ensureBundledYzjCli(options: YzjCliOptions = {}): BundledYzjCli {
  const platform = options.platform ?? process.platform;
  const {binDir,binaryPath}=managedYzjCli(options);
  if (regularFile(binaryPath)) return { binaryPath, binDir };

  // On Windows a self-update can leave only .old after an interrupted rename.
  // Retain that recovery source, and never replace an existing user binary.
  const old = binaryPath + '.old';
  const recover = platform === 'win32' && regularFile(old);
  const packageRoot = recover ? '' : options.packageRoot
    ?? bundledYzjPackageRoot();
  const source = recover ? old : join(packageRoot, 'bin', platform === 'win32' ? 'yzj-cli.exe' : 'yzj-cli');
  if (!regularFile(source)) throw new Error('云之家 CLI 二进制缺失，请运行 npm rebuild @yunzhijia/cli；Desktop 请重新安装完整安装包。');
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const staged = join(binDir, `.seed-${randomUUID()}`);
  try {
    copyFileSync(source, staged, constants.COPYFILE_EXCL);
    if (platform !== 'win32') chmodSync(staged, 0o755);
    try {
      // Both paths are in the same directory/volume. Hard-link publication is
      // atomic and exclusive on POSIX and NTFS; unsupported filesystems fail safely.
      linkSync(staged, binaryPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !regularFile(binaryPath)) throw error;
    }
  } finally {
    rmSync(staged, { force: true });
  }
  return { binaryPath, binDir };
}

/** Process-local PATH only: no shell startup files, registry, credentials or permissions. */
export function configureBundledYzjCli(options: YzjCliOptions & {
  env?: NodeJS.ProcessEnv;
  warn?: (message: string) => void;
} = {}): BundledYzjCli | null {
  try {
    const cli = ensureBundledYzjCli(options);
    const env = options.env ?? process.env;
    const windows = (options.platform ?? process.platform) === 'win32';
    const key = windows ? Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH' : 'PATH';
    const delimiter = windows ? ';' : ':';
    const normalize = (value: string) => windows ? value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : value;
    const previous = env[key];
    const entries = previous === undefined ? [] : previous.split(delimiter);
    env[key] = [cli.binDir, ...entries.filter(entry => normalize(entry) !== normalize(cli.binDir))].join(delimiter);
    if (windows) for (const other of Object.keys(env)) if (other !== key && other.toLowerCase() === 'path') delete env[other];
    return cli;
  } catch (error) {
    (options.warn ?? console.warn)(`[KTeam] 云之家 CLI 不可用：${error instanceof Error ? error.message : String(error)}。可运行 npm rebuild @yunzhijia/cli 修复。`);
    return null;
  }
}

export function bundledYzjPackageRoot():string{const resources=(process as NodeJS.Process&{resourcesPath?:string}).resourcesPath??process.env.KTEAM_DESKTOP_RESOURCES;const bundled=resources?join(resources,'yzj-cli','package'):undefined;return bundled&&existsSync(join(bundled,'package.json'))?bundled:dirname(createRequire(typeof __filename==='string'?__filename:import.meta.url).resolve('@yunzhijia/cli/package.json'));}
