import {ProductLogo} from './product-logo';
import {useEffect, useRef, useState} from 'react';
import {api, explain, type Bot} from './api';
import type {VaultControl, VaultView} from '../../../src/service/obsidian-vault';

export type VaultResponse = VaultView | {ok: true; notes: string[]; truncated: boolean} |
  {ok: true; text: string; version: string} | {ok: true; written: boolean};

type Draft = {path: string; text: string; expectedVersion: string | null};
const emptyDraft: Draft = {path: '', text: '', expectedVersion: null};

export function ObsidianConnectorSettings({bots}: {bots: Bot[]}) {
  const [vault, setVault] = useState<VaultView>();
  const [notes, setNotes] = useState<string[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [botId, setBotId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const active = useRef(0);
  const members = bots.filter(bot => !bot.isAssistant && bot.binding?.kind === 'xiaok-hosted');

  async function loadNotes(value: VaultView, current: () => boolean) {
    if (!value.root) return;
    const result = await api.controlObsidianVault({action: 'list', revision: value.revision});
    if (current() && 'notes' in result) {
      setNotes(result.notes);
      setTruncated(result.truncated);
    }
  }

  async function run(task: (current: () => boolean) => Promise<void>) {
    const generation = ++active.current;
    const current = () => active.current === generation;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await task(current);
    } catch (error) {
      if (current()) setError(explain(error));
    } finally {
      if (current()) setBusy(false);
    }
  }

  const refresh = () => run(async current => {
    const value = await api.obsidianVault();
    if (!current()) return;
    setVault(value);
    setDraft(undefined);
    setNotes([]);
    await loadNotes(value, current);
  });

  useEffect(() => {
    void refresh();
    return () => {active.current++;};
  }, []);

  const control = (input: VaultControl) => run(async current => {
    const result = await api.controlObsidianVault(input);
    if (!current()) return;
    if ('root' in result) {
      setVault(result);
      setNotes([]);
      setDraft(undefined);
      await loadNotes(result, current);
    } else if ('text' in result && input.action === 'read') {
      setDraft({path: input.path, text: result.text, expectedVersion: result.version});
    } else if ('written' in result) {
      setStatus(result.written ? '笔记已写入。' : '已取消写入。');
      if (result.written && vault && input.action === 'write') {
        setDraft(undefined);
        await loadNotes(vault, current);
      }
    }
  });

  const allowMember = (path: string) => run(async current => {
    if (!vault || !botId) return;
    const {roomId} = await api.direct({botId});
    if (!current()) return;
    const result = await api.controlObsidianVault({
      action: 'member', revision: vault.revision, member: {botId, roomId, path},
    });
    if (current() && 'root' in result) {
      setVault(result);
      setStatus('已授权。在该成员的私聊中可以请成员读取这篇笔记。');
    }
  });

  return <section className="settings-block">
    <h2><ProductLogo product="obsidian" size={21}/>Obsidian</h2>
    <p className="settings-description">授权 KTeam 访问本机 Markdown 仓库。每次新建或覆盖笔记都需要审阅正文并批准。</p>
    {vault && <p>{vault.root ?? '尚未授权目录'}</p>}
    <div className="settings-list">
      {vault && !vault.root && <button className="secondary" disabled={busy}
        onClick={() => void control({action: 'connect', revision: vault.revision})}>选择仓库目录</button>}
      {vault?.root && <>
        <button className="secondary" onClick={() => void control({action: 'disconnect', revision: vault.revision})}>撤销目录授权</button>
        <label>打开笔记 <select disabled={busy} value={draft?.expectedVersion ? draft.path : ''}
          onChange={event => {if (event.target.value) void control({action: 'read', revision: vault.revision, path: event.target.value});}}>
          <option value="">选择笔记</option>
          {notes.map(path => <option key={path} value={path}>{path}</option>)}
        </select></label>
        {truncated && <p>仓库较大，列表只显示部分笔记。</p>}
        <button className="secondary" disabled={busy} onClick={() => setDraft(emptyDraft)}>新建笔记</button>
        {draft && <fieldset disabled={busy}>
          <label>笔记路径 <input value={draft.path} placeholder="例如 收件箱/记录.md"
            readOnly={Boolean(draft.expectedVersion)} onChange={event => setDraft({...draft, path: event.target.value})}/></label>
          <label>Markdown 正文 <textarea rows={10} value={draft.text}
            onChange={event => setDraft({...draft, text: event.target.value})}/></label>
          <button className="secondary" disabled={!draft.path}
            onClick={() => void control({action: 'write', revision: vault.revision, ...draft})}>审阅并批准写入</button>
          {draft.expectedVersion && members.length > 0 && <>
            <label>授权私聊成员 <select value={botId} onChange={event => setBotId(event.target.value)}>
              <option value="">选择成员</option>
              {members.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
            </select></label>
            <button className="secondary" disabled={!botId}
              onClick={() => void allowMember(draft.path)}>仅允许此成员在私聊读取这篇笔记</button>
          </>}
        </fieldset>}
        {vault.member && <p>
          {members.find(bot => bot.id === vault.member?.botId)?.name ?? '已授权成员'} · {vault.member.path}
          {' '}<button className="secondary" disabled={busy}
            onClick={() => void control({action: 'member', revision: vault.revision, member: null})}>撤销成员读取授权</button>
        </p>}
      </>}
    </div>
    {busy && <p role="status">正在处理 Obsidian 请求…</p>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="settings-error">{error} <button className="secondary" disabled={busy} onClick={() => void refresh()}>刷新</button></p>}
  </section>;
}
