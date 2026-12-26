import {api} from './api';
import type {NetworkView} from '../../../src/protocol/aimp-network';

// Share only the in-flight read with the permission refresher. The host serializes directory operations.
let pending:Promise<NetworkView>|undefined;
export function loadAimpDirectory(){
 return pending??=api.aimpNetwork().finally(()=>{pending=undefined;});
}
