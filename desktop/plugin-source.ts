import {KTeamError} from '../src/errors.js';

export const pluginSourceLimit=512*1024;

/** Accept one JSON object. Only a pasted reply may wrap the entire object in a Markdown fence. */
export function parsePluginSource(source:string,kind:'paste'|'file'){
 if(new TextEncoder().encode(source).length>pluginSourceLimit)throw new KTeamError('plugin_source_too_large');
 const text=source.trim();
 const fence=kind==='paste'&&/^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(text);
 let manifest:unknown;
 try{manifest=JSON.parse(fence?fence[1]!:text);}
 catch{throw new KTeamError('invalid_plugin_json');}
 if(!manifest||typeof manifest!=='object'||Array.isArray(manifest))throw new KTeamError('invalid_plugin_json');
 if('manifestVersion' in manifest&&manifest.manifestVersion!==1)throw new KTeamError('plugin_manifest_version');
 return manifest;
}
