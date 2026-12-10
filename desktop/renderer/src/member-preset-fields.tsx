import {memberPresets,processReviewPreset,type MemberPresetId,type MemberPresetSetup} from '../../../src/protocol/member-presets';

export function MemberPresetFields({setup,disabled,onSelect,onChange}:{
 setup:MemberPresetSetup|undefined;
 disabled:boolean;
 onSelect:(id?:MemberPresetId)=>void;
 onChange:(setup:MemberPresetSetup)=>void;
}){
 return <>
  <fieldset disabled={disabled} className="member-preset-options">
   <legend>成员模板</legend>
   <label className="check-label member-preset-option">
    <input type="radio" name="member-preset" checked={!setup} onChange={()=>onSelect()}/>
    <span><strong>自定义成员</strong></span>
   </label>
   {memberPresets.map(preset=><label key={preset.id} className="check-label member-preset-option">
    <input type="radio" name="member-preset" checked={setup?.presetId===preset.id} onChange={()=>onSelect(preset.id)}/>
    <span><strong>{preset.name}</strong><small>{preset.description}</small></span>
   </label>)}
  </fieldset>
  {setup&&<>
   <label>职责简介
    <input maxLength={512} required value={setup.description} disabled={disabled}
     onChange={event=>onChange({...setup,description:event.target.value})}/>
   </label>
   <label>工作要求
    <textarea rows={5} maxLength={8192} required value={setup.instructions} disabled={disabled}
     onChange={event=>onChange({...setup,instructions:event.target.value})}/>
   </label>
   {setup.presetId===processReviewPreset.id&&<p className="form-note">使用内置 Agent。默认关闭文件写入和终端，技能候选由你审阅后保存。</p>}
   <p className="form-note">创建后会在会话输入框填好第一条任务草稿。你可以补充任务重点、添加附件，再发送。</p>
  </>}
 </>;
}
