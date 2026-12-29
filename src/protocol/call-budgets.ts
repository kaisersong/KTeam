export const budgetScopes=['background','group','delegation'] as const;
export type BudgetScope=typeof budgetScopes[number];
export type CallLimits={perTask:number|null;daily:number|null};
export type CallBudgets=Record<BudgetScope,CallLimits>;
export type CallBudgetPolicy={revision:number;limits:CallBudgets};
export type CallBudgetView=CallBudgetPolicy&{day:string;used:Record<BudgetScope,number>};
export type CallBudgetUpdate={expectedRevision:number;limits:CallBudgets};
export const budgetLabels={background:'后台自动任务',group:'群协作',delegation:'委派'} as const;
export function unlimitedCallBudgets():CallBudgets{
 return {
  background:{perTask:null,daily:null},
  group:{perTask:null,daily:null},
  delegation:{perTask:null,daily:null},
 };
}
