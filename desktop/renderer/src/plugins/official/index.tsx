import type {HostView} from '../../../../../src/protocol/bot-plugins';
import type {Message,Room} from '../../api';
import {BriefDialog} from './brief';
import {NebulaPlugin} from './nebula';

export interface PluginNavigation {
 rooms:Room[];
 onClose:()=>void;
 onPlan:()=>void;
 onTask:(target:string,text:string)=>void;
 onOpen:(target:{roomId:string;message?:Message})=>void;
 onKnowledge:(term?:string)=>void;
}

// Native presenters are part of the signed client. An imported manifest cannot supply a component or callback.
const presenters={
 brief_today:({rooms,onClose,onPlan,onTask,onOpen})=><BriefDialog {...{rooms,onClose,onPlan,onTask,onOpen}}/>,
 knowledge_nebula:({onClose,onKnowledge})=><NebulaPlugin {...{onClose,onKnowledge}}/>,
} satisfies Record<HostView,(actions:PluginNavigation)=>React.ReactNode>;

export function PluginDialog({operation,...actions}:PluginNavigation&{operation:HostView}){
 const Presenter=presenters[operation];
 return <Presenter {...actions}/>;
}
