// Only the voice strip makes an explicit choice. Dictation and calls keep
// their normal browser processing. Never open a display or loopback stream.
export async function openVoiceMicrophone(devices:Pick<MediaDevices,'getUserMedia'>,signal:AbortSignal,
 mode:'conversation'|'control',hearComputer?:boolean){
 signal.throwIfAborted();
 // Computer audio stays in its own read-only memory buffer and must never
 // leak into the primary command/ASR microphone stream.
 const echo=hearComputer===undefined?undefined:'all';
 const constraints:MediaTrackConstraints={
  channelCount:1,echoCancellation:echo===undefined?true:{exact:echo},
  noiseSuppression:true,autoGainControl:mode!=='control',
 };
 let audio:MediaStream;
 try{audio=await devices.getUserMedia({audio:constraints});}
 catch(error){
  signal.throwIfAborted();
  if(echo!==undefined&&error instanceof Error&&error.name==='OverconstrainedError')throw Error('voice_echo_unavailable');
  throw error;
 }
 const release=()=>audio.getTracks().forEach(track=>track.stop());
 try{
  signal.throwIfAborted();
  const tracks=audio.getAudioTracks();
  const track=tracks[0];
  if(tracks.length!==1||!track||track.readyState!=='live')throw Error('voice_recorder_unavailable');
  // A device may silently ignore an unrecognised constraint. An ordinary
  // boolean true can cancel the app's audio yet leave other apps audible.
  if(echo!==undefined&&track.getSettings().echoCancellation!==echo)throw Error('voice_echo_unavailable');
  return {audio,track,release,prepare:undefined as ((frame:Int16Array)=>void)|undefined};
 }catch(error){release();throw error;}
}

