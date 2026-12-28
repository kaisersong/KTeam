export type Observation = {
  kind: 'message' | 'meeting' | 'document';
  sourceId: string;
  scope: string;
  occurredAt: number;
  text: string;
  actor?: string;
  version?: string;
};

export type Signal = {
  term: string;
  excerpt: string;
  kind: import('./lifecycle.js').DefinitionKind;
  relation: 'mentions' | 'defines' | 'discusses' | 'decision_hint' | 'commitment_hint';
  confidence: number;
};

export type Metric = {
  formula: string;
  grain: string;
  timeBasis: string;
  filters: string;
  unit: string;
  owner: string;
};

export type Candidate = Signal & {
  id: string;
  source: 'meeting' | 'message' | 'document' | 'manual' | 'ossie';
  sourceId: string;
  occurredAt: number;
  version: string;
  count: number;
  suggestion?: string;
  conflict: boolean;
  sources: string[];
  examples?: {source:string; occurredAt:number; excerpt:string; relation:string}[];
};

export type ScanSummary = {
  messages: number;
  meetings: number;
  minutes: number;
  links: number;
  evidence: number;
};

export type Definition = {
  id: string;
  concept: string;
  term: string;
  kind: import('./lifecycle.js').DefinitionKind;
  definition: string;
  metric?: Metric;
  evidence?: string;
  author: string;
  status: 'draft' | 'review' | 'published' | 'certified' | 'rejected' | 'deprecated' | 'superseded';
  revision: number;
  version: number;
  recordedAt: number;
  validFrom?: number;
  validUntil?: number;
  reason?: string;
  steward?: string;
  replaces?: string;
};

export type PackItem = {
  id: string;
  kind: Definition['kind'] | 'Decision';
  term: string;
  definition: string;
  metric?: Metric;
  status: Definition['status'] | 'decided';
  // Present only on Decision items: the formal knowledge the decision is
  // about, who proposed it, the review reason, and the replacement chain.
  decision?: {concept: string; conceptVersion: number; principal: string;
    reason?: string; replaces?: string; supersededBy?: string};
  version: number;
  validFrom: number;
  validUntil?: number;
  recordedAt: number;
  source: {approval: string; steward: string; policyVersion?:string;collection?:{link:'operator';snapshot:string;version:string;fingerprint:string}};
  confidence: number;
  conflict: boolean;
  stale: boolean;
};

export type EvidenceEvent = {
  ref: string;
  source: 'message' | 'meeting';
  occurredAt: number;
  stage: string;
  calendarOrigin?: 'detail'|'mixed';
  evidence?: {status:'candidate';version:string;confidence:number;relation:Signal['relation']};
  excerpt: string;
};

export type EvidenceTimeline = {
  term: string;
  entries: EvidenceEvent[];
  omitted: number;
  partial: boolean;
  warnings: string[];
  retrieval?: {linked:number;checked:number;supplemented:number;calendarVerified?:boolean};
  official?: PackItem[];
  conflict?:boolean;
  trimmed?: {reason:'context_budget'|'source_limit';count:number}[];
};
