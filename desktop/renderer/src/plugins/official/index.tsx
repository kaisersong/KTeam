import type {OfficialWorkspace} from '../../../../../src/protocol/official-plugins';
import type {HostView} from '../../../../../src/protocol/bot-plugins';
import type {Message,Room} from '../../api';
import {BriefDialog} from './brief';
import {NebulaPlugin} from './nebula';

export interface PluginNavigation {
 workspace?:OfficialWorkspace;
 rooms:Room[];
 onClose:()=>void;
 onPlan:()=>void;
 onTask:(target:string,text:string)=>void;
 onOpen:(target:{roomId:string;message?:Message})=>void;
 onKnowledge:(term?:string)=>void;
}

// Native presenters are part of the signed client. An imported manifest cannot supply a component or callback.
const presenters={
 brief_today:({rooms,onClose,onPlan,onTask,onOpen,workspace})=><BriefDialog workspace={workspace?.kind==='agenda'?workspace:undefined} {...{rooms,onClose,onPlan,onTask,onOpen}}/>,
 knowledge_nebula:({onClose,onKnowledge,workspace})=><NebulaPlugin workspace={workspace?.kind==='graph'?workspace:undefined} {...{onClose,onKnowledge}}/>,
} satisfies Record<HostView,(actions:PluginNavigation)=>React.ReactNode>;

export function PluginDialog({operation,...actions}:PluginNavigation&{operation:HostView}){
 const Presenter=presenters[operation];
 return <Presenter {...actions}/>;
}
