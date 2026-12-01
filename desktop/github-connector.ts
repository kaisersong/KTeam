import type {GitHubMemberQuery} from '../src/service/github/contract.js';
import {BrowserWindow, dialog, safeStorage, shell} from 'electron';
import {GitHubConnector} from '../src/service/github/connector.js';
import {githubOAuthClientId} from '../src/service/github/official-app.js';
import {GitHubStore} from '../src/service/github/store.js';

export function desktopGitHubConnector(root: string, window: () => BrowserWindow | undefined) {
  return new GitHubConnector({
    clientId: githubOAuthClientId(),
    store: new GitHubStore(root, safeStorage),
    openExternal: url => shell.openExternal(url),
    approve: async (review, signal) => {
      const parent = window();
      if (!parent || parent.isDestroyed() || signal.aborted) return false;
      const target = `账号 @${review.login}\n仓库 ${review.repository}\n${review.target}`;
      const fullDetail = target + '\n\n' + review.content;
      const needsScrollableReview = fullDetail.length > 650 || fullDetail.split('\n').length > 12;
      if (needsScrollableReview) return reviewLongWrite(parent, target, review.content, signal);
      return confirmWrite(parent, fullDetail, signal);
    },
  });
}

async function confirmWrite(parent: BrowserWindow, detail: string, signal: AbortSignal) {
  if (parent.isDestroyed() || signal.aborted) return false;
  const {response} = await dialog.showMessageBox(parent, {
    type: 'warning',
    title: 'KTeam GitHub 写入审批',
    message: '批准这一次 GitHub 写入？',
    detail, buttons: ['取消', '批准并发送'],
    defaultId: 0, cancelId: 0, signal, noLink: true,
  });
  return response === 1 && !signal.aborted;
}

const escapeHtml = (value: string) => value.replace(/[&<>]/g, character =>
  character === '&' ? '&amp;' : character === '<' ? '&lt;' : '&gt;',
);

function reviewLongWrite(parent: BrowserWindow, target: string, content: string, signal: AbortSignal) {
  const preview = new BrowserWindow({
    parent, modal: true, show: false, width: 720, height: 600, title: 'KTeam GitHub 写入审阅',
    webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true},
  });
  const approveUrl = 'https://kteam.invalid/github/approve';
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <title>KTeam GitHub 写入审阅</title>
    <style>
      body{font:16px system-ui;margin:24px;color:CanvasText;background:Canvas}
      pre{white-space:pre-wrap;overflow-wrap:anywhere}
      article{border:1px solid GrayText;border-radius:8px;padding:12px;margin-bottom:20px}
      a{color:LinkText}
    </style>
    <h1>审阅 GitHub 写入</h1><pre>${escapeHtml(target)}</pre>
    <article><pre>${escapeHtml(content)}</pre></article>
    <a href="${approveUrl}">打开系统审批</a></html>`;
  return new Promise<boolean>(resolve => {
    let confirming = false;
    const destroy = () => {if (!preview.isDestroyed()) preview.destroy();};
    signal.addEventListener('abort', destroy, {once: true});
    preview.once('closed', () => {
      signal.removeEventListener('abort', destroy);
      resolve(false);
    });
    preview.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
    preview.webContents.on('will-navigate', event => {
      event.preventDefault();
      if (event.url !== approveUrl || confirming || signal.aborted) return;
      confirming = true;
      void confirmWrite(preview, target, signal).then(approved => {
        if (!preview.isDestroyed()) {
          resolve(approved);
          destroy();
        }
      }).catch(destroy).finally(() => {confirming = false;});
    });
    preview.webContents.once('render-process-gone', destroy);
    preview.once('ready-to-show', () => {if (!signal.aborted) preview.show();});
    void preview.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(destroy);
  });
}

type MemberGrant = {memberId: string; repository: string; revision: string};
type BridgeRequest = {id: string; grant: MemberGrant; query: GitHubMemberQuery};
type BridgeReply = {request?: BridgeRequest};

export function startGitHubMemberBridge(
  connector: GitHubConnector,
  available: () => boolean,
  exchange: (input: {grant: MemberGrant | null; completed?: {id: string; text?: string}}) => Promise<BridgeReply>,
) {
  let stopped = false;
  let advertised = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let completed: {id: string; revision: string; text?: string} | undefined;

  function currentGrant(): MemberGrant | null {
    if (!available()) return null;
    const account = connector.view().account;
    if (!account?.repository || !account.memberId || account.needsReconnect) return null;
    return {memberId: account.memberId, repository: account.repository, revision: account.revision};
  }

  async function poll() {
    if (stopped) return;
    try {
      const grant = currentGrant();
      if (!grant && !advertised) return;
      advertised = true;
      const {request} = await exchange({
        grant,
        completed: completed && {
          id: completed.id,
          text: completed.revision === grant?.revision ? completed.text : undefined,
        },
      });
      completed = undefined;
      advertised = Boolean(grant);
      if (stopped || !request) return;
      const now = currentGrant();
      const text = now && now.revision === request.grant.revision && now.memberId === request.grant.memberId
        ? await connector.readForMember(now.memberId, request.query).catch(() => undefined)
        : undefined;
      completed = {id: request.id, revision: request.grant.revision, text};
    } catch {
      // The host drops unanswered queries when their job is cancelled or their deadline expires.
    } finally {
      if (!stopped) timer = setTimeout(poll, 750);
    }
  }

  void poll();
  return () => {stopped = true; clearTimeout(timer);};
}
