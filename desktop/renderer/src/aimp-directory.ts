import {api} from './api';
import type {NetworkView} from '../../../src/protocol/aimp-network';

// Share an in-flight read across settings, the composer and permission cards.
let pending:Promise<NetworkView>|undefined;
export function loadAimpDirectory(){
 return pending??=api.aimpNetwork().finally(()=>{pending=undefined;});
}
