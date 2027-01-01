import {botPluginChange,type BotPluginLayout,type BotPluginsView} from '../../../src/protocol/bot-plugins';
import {api} from './api';

export const botPluginsChanged='kteam:bot-plugins-changed';

export async function saveBotPlugins(view:BotPluginsView,layout:BotPluginLayout){
 const input=botPluginChange(view,layout,crypto.randomUUID());
 const preview=await api.previewBotPluginChange(input);
 const result=await api.applyBotPluginChange({...input,previewId:preview.previewId});
 window.dispatchEvent(new CustomEvent(botPluginsChanged,{detail:{botId:result.botId}}));
 return result;
}
