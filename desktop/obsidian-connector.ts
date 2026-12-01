import {randomUUID} from 'node:crypto';
import {lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {BrowserWindow, dialog, safeStorage} from 'electron';
import {ObsidianVault, vaultGrant, type VaultGrant, type VaultReview} from '../src/service/obsidian-vault.js';
import type {ObsidianReadExchange} from '../src/service/obsidian-member-reads.js';

export function desktopObsidianConnector(root: string, owner: () => BrowserWindow | undefined) {
  const directory = join(root, 'obsidian');
  const file = join(directory, 'vault.enc');

  function checkStorage() {
    for (let path = directory; ; path = dirname(path)) {
      const info = lstatSync(path, {throwIfNoEntry: false});
      if (info && !info.isDirectory()) throw Error('obsidian_storage');
      if (dirname(path) === path) break;
    }
    const info = lstatSync(file, {throwIfNoEntry: false});
    if (info && (!info.isFile() || info.nlink !== 1)) throw Error('obsidian_storage');
    return info;
  }

  function secure() {
    if (!safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw Error('obsidian_storage');
    }
  }

  return new ObsidianVault({
    load() {
      if (!checkStorage()) return undefined;
      secure();
      return vaultGrant.parse(JSON.parse(safeStorage.decryptString(readFileSync(file))));
    },
    save(grant: VaultGrant | undefined) {
      checkStorage();
      if (!grant) {
        rmSync(file, {force: true});
        return;
      }
      secure();
      mkdirSync(directory, {recursive: true, mode: 0o700});
      checkStorage();
      const staged = join(directory, randomUUID() + '.enc');
      try {
        writeFileSync(staged, safeStorage.encryptString(JSON.stringify(grant)), {flag: 'wx', mode: 0o600});
        renameSync(staged, file);
      } finally {
        rmSync(staged, {force: true});
      }
    },
    async choose() {
      const parent = owner();
      if (!parent || parent.isDestroyed() || !parent.isFocused()) return undefined;
      const {canceled, filePaths} = await dialog.showOpenDialog(parent, {
        title: 'KTeam · 授权 Obsidian 仓库目录', properties: ['openDirectory'],
      });
      return !canceled && owner() === parent && !parent.isDestroyed() ? filePaths[0] : undefined;
    },
    approve(review, signal) {
      const parent = owner();
      return parent && !parent.isDestroyed() && parent.isFocused() && !signal.aborted
        ? reviewWrite(parent, review, signal) : Promise.resolve(false);
    },
  });
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function reviewWrite(parent: BrowserWindow, review: VaultReview, signal: AbortSignal) {
  const preview = new BrowserWindow({
    parent, modal: true, show: false, width: 720, height: 600, title: 'KTeam · Obsidian 写入审阅',
    webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true},
  });
  const confirmation = 'https://kteam.invalid/obsidian/approve';
  const action = review.overwrite ? '覆盖' : '新建';
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>body{font:16px system-ui;margin:24px;background:Canvas;color:CanvasText}
    pre{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid GrayText;padding:12px}
    a{color:LinkText}</style>
    <h1>${action} Obsidian 笔记</h1><p>${escapeHtml(review.target)}</p>
    <h2>完整 Markdown 正文</h2><pre><span>${escapeHtml(review.text)}</span></pre>
    <a href="${confirmation}">打开系统审批</a></html>`;
  return new Promise<boolean>(resolve => {
    let confirming = false;
    const close = () => {if (!preview.isDestroyed()) preview.destroy();};
    signal.addEventListener('abort', close, {once: true});
    preview.once('closed', () => {
      signal.removeEventListener('abort', close);
      resolve(false);
    });
    preview.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
    preview.webContents.on('will-navigate', event => {
      event.preventDefault();
      if (event.url !== confirmation || confirming || signal.aborted || parent.isDestroyed()) return;
      confirming = true;
      void dialog.showMessageBox(preview, {
        type: 'warning', title: 'KTeam · Obsidian 写入审批',
        message: `批准本次${action}笔记？`, detail: review.target,
        buttons: ['取消', '批准并写入'], defaultId: 0, cancelId: 0, noLink: true, signal,
      }).then(({response}) => {
        resolve(response === 1 && !signal.aborted && !preview.isDestroyed() && !parent.isDestroyed());
      }).finally(close).catch(() => resolve(false));
    });
    preview.webContents.once('render-process-gone', close);
    preview.once('ready-to-show', () => {if (!signal.aborted) preview.show();});
    void preview.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(close);
  });
}

export function startObsidianMemberReads(
  vault: ObsidianVault,
  available: () => boolean,
  exchange: ObsidianReadExchange,
) {
  let advertised = false;
  let completed: {id: string; revision: string; text: string} | undefined;
  const current = () => available() ? vault.memberGrant() : undefined;

  async function poll() {
    try {
      const grant = current();
      if (!grant && !advertised) return;
      advertised = true;
      const reply = await exchange({
        grant: grant ?? null,
        completed: completed && grant?.revision === completed.revision
          ? {id: completed.id, text: completed.text} : undefined,
      });
      completed = undefined;
      advertised = Boolean(grant);
      if (reply.request && current()?.revision === reply.request.grant.revision) {
        completed = {id: reply.request.id, revision: reply.request.grant.revision, text: vault.readForMember(reply.request.grant)};
      }
    } catch {
      // The host expires abandoned requests. No note contents are logged.
    } finally {
      setTimeout(poll, 750).unref();
    }
  }
  void poll();
}
