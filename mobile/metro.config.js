const{getDefaultConfig}=require('expo/metro-config');
const path=require('path');
const config=getDefaultConfig(__dirname);
config.resolver.assetExts=config.resolver.assetExts.filter(extension=>extension!=='svg');
config.resolver.sourceExts.push('svg');
config.transformer.babelTransformerPath=require.resolve('./metro-svg-transformer.cjs');
const attachmentProtocol=path.resolve(__dirname,'../src/protocol/message-attachments.ts');
config.watchFolders=[path.resolve(__dirname,'..')];
config.resolver.nodeModulesPaths=[path.resolve(__dirname,'node_modules'),path.resolve(__dirname,'../node_modules')];
const protocolRoot=path.resolve(__dirname,'../src/protocol')+path.sep;
config.resolver.resolveRequest=(context,name,platform)=>{
 if(name==='punycode')return{filePath:require.resolve('punycode/'),type:'sourceFile'};
 if(name==='sodium-native'||name==='sodium-universal')return{filePath:require.resolve('sodium-javascript'),type:'sourceFile'};
 if(context.originModulePath===attachmentProtocol&&['./inline-card.js','./model-tool-output.js'].includes(name)){
  return context.resolveRequest(context,name.slice(0,-3),platform);
 }
 // TypeScript protocol modules import with NodeNext .js suffixes; Metro needs the bare specifier.
 if(name.startsWith('./')&&name.endsWith('.js')&&String(context.originModulePath||'').startsWith(protocolRoot)){
  return context.resolveRequest(context,name.slice(0,-3),platform);
 }
 return context.resolveRequest(context,name,platform);
};
module.exports=config;
