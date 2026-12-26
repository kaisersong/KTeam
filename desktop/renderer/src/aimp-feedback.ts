import type {AimpLetter} from '../../../src/protocol/aimp-network.js';

export function permissionError(reason:unknown){
 const detail=String(reason);
 if(detail.includes('aimp_busy'))return '另一项操作正在处理，本次权限变更未提交。请稍后刷新再确认。';
 if(detail.includes('aimp_stale'))return '连接状态已变化，本次权限变更未提交。请刷新并核对申请。';
 if(detail.includes('aimp_unauthorized'))return '设备授权已失效，请在 AIMP Network 设置中重新连接。';
 if(detail.includes('aimp_invalid_permission')||detail.includes('invalid_reason'))return '请核对权限申请、等级和用途。';
 if(detail.includes('client_upgrade_required'))return '客户端与本机服务版本不一致，请更新 KTeam 后再确认权限。';
 return '暂时无法确认权限是否已变更。请刷新，核对当前等级和申请状态后再操作。';
}

const labels={waiting:'等待投递',delivered:'已投递',held_for_review:'待审核',expired:'已过期',unknown:'结果未知，请核对后再操作',rejected:'发送被拒绝'};
export function aimpMailLabel(letter:AimpLetter,receivedDelivery:boolean,receipt?:AimpLetter['status']){
 if(!letter.status){
  if(letter.act==='deliver')return '已收到对方交付';
  if(letter.act==='propose'||letter.act==='request')return '外部来信 · 本机未执行';
  return '外部来信';
 }
 const status=receipt??letter.status;
 if(receivedDelivery&&(status==='waiting'||status==='delivered'))return '同一会话已收到交付';
 return labels[status];
}
