import {ProductLogo} from './product-logo';
import {useEffect, useRef, useState, type FormEvent} from 'react';
import type {GitHubCommand, GitHubReadResult, GitHubView, GitHubWrite} from '../../../src/service/github/contract';
import {api, type Bot} from './api';

const errors: Record<string, string> = {
  github_app_unconfigured: 'KTeam 尚未配置官方 GitHub 授权应用。',
  github_secure_storage_unavailable: '系统加密存储不可用，无法保存 GitHub 授权。',
  github_store_unavailable: '无法读取或更新本地 GitHub 凭据。',
  github_authorization_failed: 'GitHub 授权未完成，请重试。',
  github_scope_missing: 'GitHub 未授予仓库权限，请重新授权。',
  github_needs_reconnect: 'GitHub 授权已失效，请重新授权。',
  github_invalid_input: '请检查仓库、对象与内容格式。',
  github_connection_changed: 'GitHub 连接或仓库已变更，本次操作已停止。',
  github_repository_changed: '仓库名称或身份已变更，请重新选择仓库。',
  github_not_found: 'GitHub 找不到此对象，或当前账号无权访问。',
  github_object_changed: '目标类型已变更，请重新选择 Issue 或 PR。',
  github_api_rejected: 'GitHub 拒绝了操作，请检查仓库权限、目标或文件版本。',
  github_api_unavailable: 'GitHub 暂时不可用，请检查网络后重试。',
  github_write_unknown: 'GitHub 写入结果未知，请到仓库核对。KTeam 不会自动重发。',
  github_write_rejected: 'GitHub 已拒绝这次写入。',
  github_write_busy: '另一个 GitHub 写入正在进行。',
  github_receipt_limit: '本地 GitHub 写入回执已达上限。',
  github_unsupported_file: '预览仅支持 256 KiB 以内的 UTF-8 文本文件。',
};

function errorText(code: string) {
  return errors[code] ?? 'GitHub 操作未完成，请刷新连接状态后重试。';
}

type WriteMode = 'comment' | 'replaceFile' | 'createPull';

export function GitHubConnectorSettings({bots}: {bots: Bot[]}) {
  const [view, setView] = useState<GitHubView>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [repo, setRepo] = useState('');
  const [readKind, setReadKind] = useState<'issues' | 'pulls' | 'contents'>('issues');
  const [objectNumber, setObjectNumber] = useState('');
  const [path, setPath] = useState('');
  const [ref, setRef] = useState('');
  const [result, setResult] = useState<GitHubReadResult>();
  const [mode, setMode] = useState<WriteMode>('comment');
  const [body, setBody] = useState('');
  const [title, setTitle] = useState('');
  const [head, setHead] = useState('');
  const [base, setBase] = useState('');
  const [review, setReview] = useState<GitHubWrite>();
  const mounted = useRef(false);
  const operation = useRef<string | undefined>(undefined);
  const sequence = useRef(0);
  const working = useRef(false);

  function receive(next: GitHubView) {
    operation.current = next.flow.operationId;
    setView(next);
  }

  useEffect(() => {
    mounted.current = true;
    void api.githubConnector().then(next => {
      if (mounted.current && !sequence.current) receive(next);
    }).catch(reason => {
      if (mounted.current) setError(errorText(reason.message));
    });
    return () => {
      mounted.current = false;
      if (operation.current) void api.controlGitHubConnector({action: 'cancel', operationId: operation.current}).catch(() => {});
    };
  }, []);

  const waiting = view?.flow.phase === 'waiting';
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const stamp = sequence.current;
      try {
        const next = await api.githubConnector();
        if (!stopped && stamp === sequence.current && !working.current) receive(next);
      } catch (reason) {
        if (!stopped && stamp === sequence.current) setError(errorText((reason as Error).message));
      }
      if (!stopped) timer = setTimeout(refresh, 700);
    }
    timer = setTimeout(refresh, 700);
    return () => {stopped = true; clearTimeout(timer);};
  }, [waiting]);

  const account = view?.account;
  const revision = account?.revision;
  const repository = account?.repository;
  const members = bots.filter(bot => !bot.isAssistant && bot.binding?.kind === 'xiaok-hosted');

  async function run(command: GitHubCommand) {
    if (working.current) return;
    working.current = true;
    const stamp = ++sequence.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await api.controlGitHubConnector(command);
      if (!mounted.current) {
        if (command.action === 'connect' && 'flow' in next && next.flow.operationId) {
          void api.controlGitHubConnector({action: 'cancel', operationId: next.flow.operationId}).catch(() => {});
        }
        return;
      }
      if ('flow' in next) receive(next);
      if ('result' in next) setResult(next.result);
      if ('receipt' in next) {
        setReview(undefined);
        setNotice(next.receipt.status === 'cancelled' ? '已取消写入。' :
          'GitHub 已接收写入' + (next.receipt.reference ? ' · ' + next.receipt.reference : '。'));
        if (next.receipt.status === 'accepted') {
          setBody('');
          setResult(undefined);
        }
      }
    } catch (reason) {
      if (!mounted.current) return;
      setError(errorText((reason as Error).message));
      const next = await api.githubConnector().catch(() => undefined);
      if (next && mounted.current && stamp === sequence.current) receive(next);
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function selectRepo(event: FormEvent) {
    event.preventDefault();
    if (!revision) return;
    setResult(undefined);
    setReview(undefined);
    void run({action: 'select', revision, repository: repo.trim()});
  }

  function read(event: FormEvent) {
    event.preventDefault();
    if (!revision) return;
    setResult(undefined);
    const command = readKind === 'contents'
      ? {action: 'contents' as const, revision, path, ref: ref.trim() || undefined}
      : {action: 'read' as const, revision, kind: readKind, number: objectNumber ? Number(objectNumber) : undefined};
    void run(command);
  }

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!revision) return;
    const requestId = crypto.randomUUID();
    if (mode === 'replaceFile') {
      if (!result?.file) return;
      const {path: filePath, ref: branch, sha} = result.file;
      setReview({action: mode, revision, requestId, path: filePath, branch, sha, message: title, content: body});
    } else if (mode === 'createPull') {
      setReview({action: mode, revision, requestId, title, body, head, base});
    } else {
      const fields = new FormData(event.currentTarget);
      setReview({action: mode, revision, requestId, kind: fields.get('target') === 'pulls' ? 'pulls' : 'issues',
        number: Number(fields.get('number')), body});
    }
  }

  return <section className="settings-block">
    <h2><ProductLogo product="github" size={21}/>GitHub</h2>
    <p className="settings-description">用 GitHub 授权连接 KTeam，选择要访问的仓库。评论、提交文件和创建 PR 须逐次审批。</p>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {view?.configured === false && <p role="status">{errorText('github_app_unconfigured')}</p>}
    {account && <p><strong>@{account.login}</strong> · {account.needsReconnect ? '需要重新授权' : '已连接'}{repository && ' · ' + repository}</p>}
    {waiting && <div role="status">
      <p>请在系统浏览器完成授权。{view.flow.userCode && <>如网页要求输入代码，请输入 <strong>{view.flow.userCode}</strong>。</>}</p>
      <button className="secondary" disabled={busy || !view.flow.operationId} onClick={() => {
        if (view.flow.operationId) void run({action: 'cancel', operationId: view.flow.operationId});
      }}>取消授权</button>
    </div>}
    {view?.flow.phase === 'failed' && <p className="settings-error" role="alert">{errorText(view.flow.error ?? '')}</p>}
    {view?.flow.phase === 'timed_out' && <p role="status">授权已超时，可以重新连接。</p>}
    {view?.flow.phase === 'cancelled' && <p role="status">已取消授权，可以重新连接。</p>}
    <div className="integration-buttons">
      {(!account || account.needsReconnect) && <button className="primary" disabled={!view?.configured || busy || waiting}
        onClick={() => void run({action: 'connect'})}>{account ? '重新授权' : '授权连接'}</button>}
      {account && <button className="secondary" disabled={busy} onClick={() => {
        setResult(undefined);
        setReview(undefined);
        setBody('');
        void run({action: 'disconnect'});
      }}>断开连接</button>}
    </div>
    {account && !account.needsReconnect && <>
      <form className="model-config-form" onSubmit={selectRepo}>
        <label>指定仓库<input required placeholder={repository ?? 'owner/name'} value={repo} onChange={e => setRepo(e.target.value)} /></label>
        <button className="secondary" disabled={busy || Boolean(review)}>选用仓库</button>
      </form>
      {repository && <>
        <label>成员只读授权（仅私聊）
          <select value={account.memberId ?? ''} disabled={busy || Boolean(review)} onChange={e => {
            if (revision) void run({action: 'grantMember', revision, memberId: e.target.value || null});
          }}>
            <option value="">未授权成员</option>
            {account.memberId && !members.some(bot => bot.id === account.memberId) &&
              <option value={account.memberId}>原授权成员不可用</option>}
            {members.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </select>
        </label>
        <form className="model-config-form" onSubmit={read}>
          <h3>只读查询</h3>
          <label>查询对象<select value={readKind} onChange={e => setReadKind(e.target.value as typeof readKind)}>
            <option value="issues">Issue</option><option value="pulls">PR</option><option value="contents">代码 / 文件</option>
          </select></label>
          {readKind === 'contents' ? <>
            <label>路径<input value={path} placeholder="留空查看根目录" onChange={e => setPath(e.target.value)} /></label>
            <label>分支或引用<input value={ref} placeholder="留空使用默认分支" onChange={e => setRef(e.target.value)} /></label>
          </> : <label>编号<input type="number" min="1" value={objectNumber} placeholder="留空查看最近列表" onChange={e => setObjectNumber(e.target.value)} /></label>}
          <button className="secondary" disabled={busy || Boolean(review)}>查询</button>
        </form>
        {result && <div className="integration-card">
          <pre className="mail-preview-body">{result.text === '' ? '结果为空。' : result.text}</pre>
          {result.file && result.file.content.length <= 16000 && <button className="text-link" disabled={busy || Boolean(review)} onClick={() => {
            setMode('replaceFile');
            setBody(result.file!.content);
            setTitle('');
          }}>编辑此文件</button>}
        </div>}
        {review ? <div className="integration-card">
          <h3>审阅 GitHub 写入</h3>
          <p>@{account.login} · {repository} · {review.action === 'comment'
            ? (review.kind === 'issues' ? 'Issue #' : 'PR #') + review.number
            : review.action === 'replaceFile' ? review.branch + ' / ' + review.path + ' · SHA ' + review.sha
            : review.head + ' → ' + review.base}</p>
          <pre className="mail-preview-body">{review.action === 'replaceFile' ? review.message + '\n\n' + review.content
            : review.action === 'createPull' ? review.title + '\n\n' + review.body : review.body}</pre>
          <div className="integration-buttons">
            <button className="secondary" disabled={busy} onClick={() => setReview(undefined)}>返回编辑</button>
            <button className="primary" disabled={busy || review.revision !== revision} onClick={() => void run(review)}>打开系统审批</button>
          </div>
        </div> : <form className="model-config-form" onSubmit={preview}>
          <h3>申请写入</h3>
          <label>操作<select value={mode} onChange={e => {
            setMode(e.target.value as WriteMode); setBody(''); setTitle('');
          }}>
            <option value="comment">发表评论</option>
            <option value="replaceFile" disabled={!result?.file || result.file.content.length > 16000}>替换文件</option>
            <option value="createPull">创建 PR</option>
          </select></label>
          {mode === 'comment' && <>
            <label>评论目标<select name="target"><option value="issues">Issue</option><option value="pulls">PR</option></select></label>
            <label>对象编号<input name="number" type="number" min="1" required /></label>
          </>}
          {mode === 'replaceFile' && <p>{result?.file ? result.file.ref + ' / ' + result.file.path : '请先按分支查询文件，再选择编辑此文件。'}</p>}
          {mode === 'createPull' && <>
            <label>来源分支<input required value={head} onChange={e => setHead(e.target.value)} /></label>
            <label>目标分支<input required value={base} onChange={e => setBase(e.target.value)} /></label>
          </>}
          {mode !== 'comment' && <label>{mode === 'replaceFile' ? '提交说明' : 'PR 标题'}<input required maxLength={256} value={title} onChange={e => setTitle(e.target.value)} /></label>}
          <label>{mode === 'replaceFile' ? '完整替换内容' : '正文'}<textarea required={mode === 'comment'} maxLength={16000} rows={6} value={body} onChange={e => setBody(e.target.value)} /></label>
          <button className="secondary" disabled={busy || (mode === 'replaceFile' && !result?.file)}>审阅写入</button>
        </form>}
      </>}
    </>}
  </section>;
}
