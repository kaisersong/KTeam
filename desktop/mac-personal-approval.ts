import {BrowserWindow, dialog} from 'electron';
import type {Review} from '../src/service/mac-personal-contract.js';

const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function approveMacPersonal(owner: BrowserWindow | undefined, review: Review, signal: AbortSignal) {
  if (!owner || owner.isDestroyed() || !owner.isFocused() || signal.aborted) return Promise.resolve(false);
  const type = review.content.kind === 'event' ? '日历事件' : '提醒事项';
  const action = review.id ? '修改' : '创建';
  const fields = [
    ['目标列表', review.calendar], ['列表 ID', review.calendarId],
    ...(review.id ? [['项目 ID', review.id]] : []),
    ['标题', review.content.title],
    ...(review.content.kind === 'event'
      ? [['开始时间', review.content.start], ['结束时间', review.content.end]]
      : [['到期时间', review.content.due ?? '无']]),
    ['备注', review.content.notes], ['地点', review.content.location],
  ] as const;
  const confirm = 'https://kteam.invalid/mac-personal/approve';
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>body{font:16px system-ui;margin:24px;background:Canvas;color:CanvasText}pre{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;border:1px solid GrayText;padding:12px}a{color:LinkText}dt{font-weight:600}dd{margin:0}</style>
    <h1>${action}${type}</h1><dl>${fields.map(([key,value]) =>
      `<dt>${key}</dt><dd><pre>${escapeHtml(value || '（空）')}</pre></dd>`).join('')}</dl>
    <a href="${confirm}">打开系统审批</a></html>`;
  const preview = new BrowserWindow({
    parent: owner, modal: true, show: false, width: 680, height: 620,
    title: 'KTeam · Mac 连接器写入审阅',
    webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true},
  });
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
      if (event.url !== confirm || confirming || signal.aborted || owner.isDestroyed()) return;
      confirming = true;
      void dialog.showMessageBox(preview, {
        type: 'warning', title: 'KTeam · Mac 连接器写入审批',
        message: `批准本次${action}${type}？`,
        buttons: ['取消', '批准并写入'], defaultId: 0, cancelId: 0, noLink: true, signal,
      }).then(({response}) => resolve(response === 1 && !signal.aborted && !owner.isDestroyed()))
        .catch(() => resolve(false)).finally(close);
    });
    preview.webContents.once('render-process-gone', close);
    preview.once('ready-to-show', () => {if (!signal.aborted) preview.show();});
    void preview.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(close);
  });
}
