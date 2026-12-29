import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Smartphone, QrCode, RefreshCw, ShieldCheck } from "lucide-react";
import { mobileDeviceLabel, mobilePairConfirmation } from "../../../src/protocol/mobile-pairing";
import { api, explain } from "./api";

type Device = {
  id: string;
  name: string;
  createdAt: number;
  pairedAt?: number;
  lastConnectedAt?: number;
  allowApprovals: boolean;
  allowTaskReview?: boolean;
};

function ConnectedDevice({ device, busy, change }: {
  device: Device;
  busy: boolean;
  change: (input: {action: "revoke" | "rename"; id: string; name?: string}) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<"view" | "rename" | "revoke">("view");
  const [name, setName] = useState(device.name);
  const label = mobileDeviceLabel(device.id);
  return (
    <div className="settings-field mobile-device">
      <div>
        <strong><bdi>{device.name}</bdi> · {label}</strong>
        <small>{device.allowApprovals ? "可处理审批" : "不可处理审批"} · {device.allowTaskReview?"可验收任务":"不可验收任务"}</small>
        <small>{device.lastConnectedAt ? "上次连接" : "配对时间"} {new Date(device.lastConnectedAt ?? device.pairedAt ?? device.createdAt).toLocaleString()}</small>
        {mode === "revoke" && (
          <p role="alert">撤销后，这台设备将失去访问权限，恢复访问需重新配对。请在手机设置中核对编号 {label}。</p>
        )}
      </div>
      {mode === "rename" ? (
        <form className="mobile-device-actions" onSubmit={async event => {
          event.preventDefault();
          if (!busy && name.trim() && await change({action:"rename", id:device.id, name:name.trim()})) setMode("view");
        }}>
          <input aria-label="设备备注名" autoFocus maxLength={40} value={name} onChange={e => setName(e.target.value)} />
          <button className="primary" disabled={busy || !name.trim()}>保存</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setMode("view")}>取消</button>
        </form>
      ) : mode === "revoke" ? (
        <div className="mobile-device-actions">
          <button className="secondary" disabled={busy} onClick={() => setMode("view")}>取消</button>
          <button className="secondary" disabled={busy} onClick={() => void change({action:"revoke", id:device.id})}>确认撤销</button>
        </div>
      ) : (
        <div className="mobile-device-actions">
          <button className="text-button" disabled={busy} onClick={() => { setName(device.name); setMode("rename"); }}>修改备注</button>
          <button className="secondary" disabled={busy} onClick={() => setMode("revoke")}>撤销连接</button>
        </div>
      )}
    </div>
  );
}

export function MobileSettings() {
  const [data, setData] = useState<any>(),
    [invite, setInvite] = useState<any>(),
    [qr, setQr] = useState(""),
    [syncFailed, setSyncFailed] = useState(false),
    [error, setError] = useState(""),
    [copied, setCopied] = useState(false),
    [busy, setBusy] = useState(false),
    [relayUrl, setRelayUrl] = useState(""),
    [relayToken, setRelayToken] = useState(""),
    [typedFingerprint, setTypedFingerprint] = useState<Record<string, string>>({}),
    [approvalGrants, setApprovalGrants] = useState<Record<string, boolean>>({}),
    [reviewGrants, setReviewGrants] = useState<Record<string, boolean>>({});
  const [now, setNow] = useState(Date.now());
  const preparing = useRef(false);
  const updating = useRef(false);
  const revision = useRef(0);
  const load = async () => {
    if (updating.current || preparing.current) return;
    const request = ++revision.current;
    try {
      const v = await api.mobileSettings();
      if (request === revision.current) {
        setData(v);
        setSyncFailed(false);
      }
    } catch {
      if (request === revision.current) setSyncFailed(true);
    }
  };
  useEffect(() => {
    void showCode();
    const id = setInterval(() => void load(), 3000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(id);
      clearInterval(clock);
    };
  }, []);
  const change = async (input: any) => {
    if (updating.current || preparing.current) return false;
    updating.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    try {
      const v = await api.changeMobileSettings(input);
      setSyncFailed(false);
      if (v.payload) {
        setInvite(v);
        setQr(
          await QRCode.toDataURL(v.link, {
            width: 256,
            margin: 2,
            errorCorrectionLevel: "M",
          }),
        );
      } else {
        setData(v);
        if (input.action === "disable" || input.id === invite?.payload?.inviteId) {
          setInvite(undefined);
          setQr("");
          setCopied(false);
        }
      }
      return true;
    } catch (e) {
      setError(explain(e));
      return false;
    } finally {
      updating.current = false;
      setBusy(false);
    }
  };
  const showCode = async () => {
    if (preparing.current || updating.current) return;
    preparing.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      const current = await api.mobileSettings();
      setSyncFailed(false);
      setData(current);
      if (!current.enabled)
        setData(await api.changeMobileSettings({ action: "enable" }));
      const next = await api.changeMobileSettings({ action: "invite", confirmation: mobilePairConfirmation });
      const image = await QRCode.toDataURL(next.link, {
        width: 256,
        margin: 2,
        errorCorrectionLevel: "M",
      });
      setInvite(next);
      setQr(image);
      setNow(Date.now());
    } catch (e) {
      setError(explain(e));
    } finally {
      preparing.current = false;
      setBusy(false);
    }
  };
  const expiresAt = invite?.payload?.expiresAt ?? 0;
  const expired = !!invite && now >= expiresAt;
  const currentClaim = data?.requests?.some((request: any) => request.id === invite?.payload?.inviteId);
  return (
    <section>
      <h2>
        <Smartphone size={22} /> 手机连接
      </h2>
      <p className="settings-description">
        在手机 KTeam 扫码，经这台电脑批准后访问本机同步的会话。未配置远程中继时，手机通过局域网连接。
      </p>
      {error && (
        <p role="alert" className="flow-error">
          {error}
        </p>
      )}
      {syncFailed && <p role="status" className="settings-description">设备状态暂时无法更新，正在重试。请核对后再操作。</p>}
      {busy && preparing.current && !invite && (
        <p role="status" className="settings-description">
          正在准备二维码…
        </p>
      )}
      {((!invite && !busy) || expired) && (
        <button
          className="primary"
          disabled={busy}
          onClick={() => void showCode()}
        >
          <QrCode size={18} /> {expired ? "刷新二维码" : "重新生成二维码"}
        </button>
      )}
      {data?.enabled && (
        <>
          <div className="settings-toolbar">
            <button
              className="icon-button"
              aria-label="刷新手机状态"
              onClick={() => void load()}
            >
              <RefreshCw size={16} />
            </button>
          </div>
          {invite && (
            <div className="mobile-pairing">
              {!expired && !currentClaim && (
                <img width={256} height={256} src={qr} alt="手机配对二维码" />
              )}
              <p role="status">
                {expired
                  ? "二维码已过期，请刷新后再扫描。"
                  : currentClaim
                    ? "已收到连接请求，请核对设备上的配对码。"
                    : `扫码后，在此核对配对码。二维码还剩 ${Math.max(0, Math.ceil((expiresAt - now) / 1000))} 秒。`}
              </p>
              {!expired && !currentClaim && (
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() => void showCode()}
                >
                  换一个二维码
                </button>
              )}
              {!expired && !currentClaim && (
                <details>
                  <summary>无法扫码？</summary>
                  <button
                    className="secondary"
                    onClick={() => {
                      void api
                        .copyMobileInvitation({ link: invite.link })
                        .then(() => {
                          setCopied(true);
                          setError("");
                        })
                        .catch(() =>
                          setError("当前无法复制链接，请用手机扫描上方二维码。"),
                        );
                    }}
                  >
                    {copied ? "已复制配对链接" : "复制配对链接"}
                  </button>
                </details>
              )}
            </div>
          )}
          {data.requests?.map((r: any) => {
            const canCompare = typeof r.claimId === "string" && typeof r.verificationCode === "string";
            const grantKey = canCompare ? r.claimId : r.id;
            const fingerprint = (typedFingerprint[r.id] ?? "").trim().toLowerCase();
            return (
              <div className="settings-field mobile-device" key={r.id}>
                <div>
                  <strong><bdi>{r.name}</bdi> 请求连接</strong>
                  {canCompare ? (
                    <>
                      <code className="mobile-pairing-code" aria-label={"配对码 " + r.verificationCode}>
                        {r.verificationCode}
                      </code>
                      <small>请核对设备上显示的配对码</small>
                    </>
                  ) : <small>输入设备上显示的配对码</small>}
                  <p>连接后可查看本机同步的会话和文件、发送消息并管理工作。</p>
                  <label className="mobile-permission">
                    <input type="checkbox" checked={approvalGrants[grantKey] === true} disabled={busy}
                      onChange={event => {
                        const enabled = event.currentTarget.checked;
                        setApprovalGrants(previous => ({ ...previous, [grantKey]: enabled }));
                      }} />
                    允许这台设备批准或拒绝电脑上的操作
                  </label>
                  <label className="mobile-permission">
                    <input type="checkbox" checked={reviewGrants[grantKey]===true} disabled={busy}
                      onChange={event=>{
                        const enabled=event.currentTarget.checked;
                        setReviewGrants(previous=>({...previous,[grantKey]:enabled}));
                      }}/>
                    允许这台设备验收已交付的任务
                  </label>
                  <small>这两项权限独立生效。未勾选时仍可查看，需在电脑或其他获准设备上确认。</small>
                </div>
                {!canCompare && (
                  <input
                    aria-label={"配对码 " + r.name}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={12}
                    value={typedFingerprint[r.id] ?? ""}
                    placeholder="设备上的配对码"
                    onChange={(e) =>
                      setTypedFingerprint((current) => ({ ...current, [r.id]: e.target.value }))
                    }
                  />
                )}
                <button
                  className="primary"
                  disabled={busy || r.expiresAt <= now || (!canCompare && !/^[0-9a-f]{12}$/.test(fingerprint))}
                  onClick={() => void change({
                    action: "approve",
                    id: r.id,
                    ...(canCompare ? { claimId: r.claimId } : { fingerprint }),
                    allowApprovals: approvalGrants[grantKey] === true,
                    ...(reviewGrants[grantKey] ? {allowTaskReview:true} : {}),
                  })}
                >
                  <ShieldCheck size={16} />
                  {canCompare ? "配对码一致，确认连接" : "确认连接"}
                </button>
              </div>
            );
          })}
          <h3>已连接手机</h3>
          {!data.devices?.filter((d: any) => !d.revokedAt).length && (
            <p className="muted">尚未连接手机</p>
          )}
          {data.devices
            ?.filter((d: any) => !d.revokedAt)
            .map((d: Device) => <ConnectedDevice key={d.id + ":" + d.pairedAt} device={d} busy={busy} change={change} />)}
          <details>
            <summary>远程连接</summary>
            <p className="settings-description">
              配置加密中继后，离开同一 Wi-Fi
              仍能连接此电脑。中继地址和凭据由服务部署方提供。中继失败时，手机仍会尝试局域网直接连接。
              {data.relay?.configured
                ? ` 当前远程中继是 ${data.relay.url}。`
                : " 当前没有配置远程中继。"}
            </p>
            <input
              aria-label="中继地址"
              placeholder="wss://relay.example.com"
              value={relayUrl}
              onChange={(e) => setRelayUrl(e.target.value)}
            />
            <input
              aria-label="中继凭据"
              type="password"
              value={relayToken}
              onChange={(e) => setRelayToken(e.target.value)}
            />
            <button
              className="secondary"
              disabled={busy || !relayUrl || !relayToken}
              onClick={() =>
                void change({
                  action: "relay",
                  url: relayUrl,
                  token: relayToken,
                })
              }
            >
              保存中继
            </button>
            {data.relay?.configured && (
              <p className="muted">
                {data.relayStatus === "connected" ? "已连接" : "正在连接中继"}{" "}
                {data.relay.url}
              </p>
            )}
          </details>
          <button
            className="text-button"
            disabled={busy}
            onClick={() => void change({ action: "disable" })}
          >
            关闭手机连接
          </button>
        </>
      )}
    </section>
  );
}
