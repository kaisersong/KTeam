import { type DshARecord } from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import type { AdmissionRuntime } from '../desktop-multi-agent-store.js';
import { createAdmissionRecords } from './records.js';
import { createAuthorityRecords } from './authority.js';
import { createAdmissionBaseline } from './baseline.js';
import { createAdmissionEvaluation } from './evaluation.js';
import { createDraftBasis } from './draft-basis.js';
import { createAdmissionDecisions } from './decisions.js';
import type { DshClaimedCommandView, DshDraftAdmissionRequestView } from './contracts.js';

// Claims and proposals are per store. A durable command id alone grants no authority.
export function createAdmissionServices(runtime: AdmissionRuntime) {
  const records = createAdmissionRecords(runtime);
  const authority = createAuthorityRecords({ ...runtime, ...records });
  const baseline = createAdmissionBaseline({ ...runtime, ...records, ...authority });
  const evaluation = createAdmissionEvaluation({ ...runtime, ...records, ...authority, ...baseline });
  const draftBasis = createDraftBasis({ ...runtime, ...records, ...authority, ...baseline });
  const decisions = createAdmissionDecisions({ ...runtime, ...authority, ...evaluation });

  const commandClaims = new WeakMap<
    object,
    { realm: unknown; view: DshClaimedCommandView }
  >();
  const admissionProposals = new WeakMap<
    object,
    {
      realm: unknown;
      frame: object;
      context: unknown;
      data: DshARecord;
      calculation: ReturnType<typeof evaluation.calculateAdmission>;
      view: DshDraftAdmissionRequestView;
      accept(commandId: string): void;
    }
  >();
  const draftProposals = new WeakMap<
    object,
    {
      realm: unknown;
      data: DshARecord;
      view: DshDraftAdmissionRequestView;
      command: Readonly<DshARecord>;
      scopeId: string;
      targetDomain: string;
      accept(commandId: string): void;
    }
  >();
  // Warm original authority inventory only; durable JSON never reconstructs it.
  const warmCommandAuthorities: Array<{
    commandId: string;
    receipt: object;
    reserveProof: object;
    current(): void;
    reserved(): void;
    local(): void;
  }> = [];

  return {
    ...runtime, ...records, ...authority, ...baseline, ...evaluation, ...draftBasis,
    ...decisions,
    commandClaims, admissionProposals, draftProposals, warmCommandAuthorities,
  };
}

export type AdmissionServices = ReturnType<typeof createAdmissionServices>;
