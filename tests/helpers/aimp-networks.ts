import {AimpNetwork} from '../../src/service/aimp-network.js';

// The fixture may keep a sender and a restored reader alive at once. Close both
// before removing the root, including on Windows where SQLite holds a file lock.
export function aimpTestNetworks(){
 const instances:AimpNetwork[]=[];
 return {
  open(...args:ConstructorParameters<typeof AimpNetwork>){
   const network=new AimpNetwork(...args);
   instances.push(network);
   return network;
  },
  close(){
   for(const network of instances.splice(0))network.close();
  }
 };
}
