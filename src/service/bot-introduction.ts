import type {MemberPresetSetup} from '../protocol/member-presets.js';

const study = {
  question: '你最近在学什么？告诉我你的目标和每天能留出的时间，我们一起定下今天能完成的一步。',
  suggestions: ['帮我定一个学习计划', '陪我复习今天学的内容', '帮我弄懂一个知识点'],
};
const design = {
  question: '你想先做品牌视觉、梳理产品界面，还是打磨落地页？哪怕只有一个想法，也可以从那里聊起。',
  suggestions: ['一起定品牌视觉方向', '帮我梳理产品界面', '看看我的落地页'],
};
const review = {
  question: '手头有哪份方案想一起看看？发来草稿或最拿不准的一段，我帮你找出风险和还需要验证的地方。',
  suggestions: ['帮我评审一份方案', '先列出需要验证的假设'],
};
const assistant = {
  question: '今天你最想推进哪件事？我们可以一起理清目标，也可以给它找个合适的搭档。',
  suggestions: ['帮我梳理今天的优先级', '帮我创建一个资料核对 Bot', '帮我创建一个群聊'],
};
const roles = [
  {name: /学习|督学|辅导|家教|备考|学伴|tutor|study/i, opening: study},
  {name: /设计|视觉|design|\bUX\b|\bUI\b/i, opening: design},
  {name: /评审|审阅|核对|review/i, opening: review},
  {name: /产品|product manager/i, opening: {
    question: '你想为谁解决什么问题？我们可以从一个用户场景出发，列出第一版最值得做的功能。',
    suggestions: ['梳理一个用户场景', '一起排功能优先级'],
  }},
  {name: /开发|工程师|程序员|架构|技术|研发|\bCTO\b|developer|engineer/i, opening: {
    question: '你在搭新功能，还是遇到了一个难定位的问题？把预期效果或报错发来，我们一起拆解。',
    suggestions: ['一起拆解技术方案', '帮我分析一个报错'],
  }},
  {name: /写作|文案|编辑|撰稿|writer|editor/i, opening: {
    question: '这次想写给谁看？给我一个主题或一段草稿，我们可以一起想开头，也可以直接改稿。',
    suggestions: ['一起构思文章提纲', '帮我修改一段草稿'],
  }},
  {name: /研究|调研|分析|research|analyst/i, opening: {
    question: '你想弄清哪个问题？给我一个主题或一份材料，我们可以先列出要核实的证据。',
    suggestions: ['一起梳理研究问题', '帮我分析已有材料'],
  }},
  {name: /运营|市场|营销|marketing/i, opening: {
    question: '你想触达哪群人，希望他们接下来做什么？我们可以一起想活动主题或梳理推广计划。',
    suggestions: ['策划一次活动', '梳理目标受众'],
  }},
  {name: /负责人|总经理|\bCEO\b|管理/i, opening: {
    question: '眼下有哪件事需要拍板？说说目标和限制，我们可以一起权衡取舍，找到下一步。',
    suggestions: ['一起排近期优先级', '帮我比较两个方案'],
  }},
];

export function botIntroduction(name: string, kind: 'direct' | 'assistant', setup?: MemberPresetSetup) {
  const displayName = name.replace(/ · KTeam [a-f0-9]{6}$/i, '').replace(/\s+/g, ' ').trim();
  const plain = (value:string) => value.replace(/[\\`*_~\[\]<>]/g, '\\$&');
  const specialty = displayName.match(/^(.{2,}?)(?:小助手|助手|助理|顾问|教练|专家|专员|导师|老师|师)$/u)?.[1];
  const opening = kind === 'assistant' ? assistant : setup?.presetId === 'plan-review' ? review
    : roles.find(role => role.name.test(displayName))?.opening ?? (specialty ? {
      question: '关于' + plain(specialty) + '，你现在最想解决哪个问题？说说你的目标，或者举个最近碰到的例子。',
      suggestions: ['梳理我的' + specialty + '目标', '一起分析一个具体问题'],
    } : {
      question: '你希望我先帮你做什么？可以给我一个要解决的问题、一份材料，或说说你想要的结果。',
      suggestions: ['一起梳理我的目标', '帮我看看一份材料'],
    });
  return {text: '你好，我是' + plain(displayName) + '。' + opening.question, suggestions: opening.suggestions};
}
