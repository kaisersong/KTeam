import {dialog,type BrowserWindow} from 'electron';
import type {TelegramConfirmation} from '../src/service/telegram/telegram-connector.js';

/** Telegram send approval lives outside main.ts so updater source checks stay narrow. */
export async function confirmTelegramSend(
 window:BrowserWindow|undefined,
 approval:TelegramConfirmation,
 stillCurrent:(owner:BrowserWindow)=>boolean,
):Promise<boolean> {
 const owner=window;
 if(!owner||owner.isDestroyed()||!owner.isFocused())return false;
 const result=await dialog.showMessageBox(owner,{
  type:'question',title:'KTeam · Telegram 发送审批',message:'批准向此 Telegram 会话发送回复？',
  detail:`@${approval.bot} → ${approval.title}（会话 ${approval.chatId}${approval.threadId ? '，话题 '+approval.threadId : ''}）\n\n${approval.text}`,
  buttons:['取消','批准并发送'],defaultId:0,cancelId:0,noLink:true,
 });
 return result.response===1&&stillCurrent(owner)&&!owner.isDestroyed();
}
