import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isNebulaSnapshot} from '../src/ontology/nebula.js';

// Main calls this only with the result of a native single-file picker.
export async function readOntologySnapshot(selected:string){
  const invalid=()=>new Error('ontology_snapshot_invalid');
  if(!/\.json$/i.test(selected))throw invalid();
  const file=await open(selected,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=await file.stat();
    if(!info.isFile()||info.size>12*1024*1024||!info.size)throw invalid();
    const data=Buffer.alloc(info.size+1);
    let offset=0;
    while(offset<data.length){
      const {bytesRead}=await file.read(data,offset,data.length-offset,null);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    if(offset!==info.size)throw invalid();
    const snapshot:unknown=JSON.parse(data.toString('utf8',0,offset));
    if(!isNebulaSnapshot(snapshot))throw invalid();
    return snapshot;
  }finally{await file.close();}
}
