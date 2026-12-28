import type { FrozenAutoAdmissionWindow, FrozenSemanticAssessment } from '../../../src/runtime/admission/types.js';
import type { DshARecord } from '../../../src/runtime/multi-agent/dsh-admission-data.js';

export type { FrozenAutoAdmissionWindow, FrozenSemanticAssessment };

export interface DshClaimedCommandView {
  readonly commandId: string;
  readonly operationKey: string;
  readonly operation: 'apply_dsh_control' | 'apply_dsh_command' | 'prepare_dsh_slot';
  readonly command: Readonly<DshARecord>;
  readonly scope: Readonly<{
    profileId: string;
    workspaceId: string;
  }>;
  readonly expectedOwnerDomainId: string;
  readonly budgetReservation: Readonly<{
    receipt: object;
    reserveProof: object;
  }> | null;
  assertCurrent(): void;
  assertLocal(): void;
}

export interface DshGithubReadCommon {
  readonly schemaVersion: 1;
  readonly profileId: string;
  readonly workspaceId: string;
  readonly tenantId: string;
  readonly accountId: string;
  readonly mode: 'observe' | 'auto_draft';
  readonly configurationRevision: number;
  readonly prefixModeGuardsHash: string;
  readonly guardRevisions: readonly Readonly<{
    scopeKey: string;
    epoch: number;
    revision: number;
  }>[];
  readonly minimumIntervalMs: number;
  assertCurrent(): void;
  assertLocal(): void;
}

export type DshGithubReadAuthority = DshGithubReadCommon & (Readonly<{
  kind: 'source_binding';
  sourceBindingId: string;
  credentialEpoch: number;
  providerAccountId: string;
  repository: Readonly<{
    repositoryId: string;
    nodeId: string;
    owner: string;
    repo: string;
  }>;
  candidateIssueRefs: readonly Readonly<{
    issueId: string;
    issueNumber: number;
  }>[];
  verifiedIssueRefs: readonly Readonly<Record<string, unknown>>[];
  sourceBindingRevision: number;
  sourceBindingVersion: number;
  actorMappingVersion: number;
  provenanceVersion: number;
  authScope: Readonly<{
    tenantId: string;
    workspaceId: string;
    connectionId: string;
    providerAccountId: string;
    repositoryId: string;
    credentialEpoch: number;
  }>;
  selection: Readonly<Record<string, unknown>>;
}> | Readonly<{
  kind: 'source_setup';
  setupId: string;
  candidateRepository: Readonly<{
    owner: string;
    repo: string;
  }>;
}>);

export interface DshDesktopState {
  readonly schemaVersion: 1;
  readonly storageScope: Readonly<{
    profileId: string;
    workspaceId: string;
  }>;
  readonly authority: DshARecord | null;
  readonly sourceSetups: readonly DshARecord[];
  readonly sourceConfigurations: readonly DshARecord[];
  readonly modes: readonly DshARecord[];
  readonly scopePolicies: readonly DshARecord[];
  readonly sourceCheckpoints: readonly DshARecord[];
  readonly pendingOwnerCommands: readonly Readonly<{
    commandId: string;
    ownerDomain: string;
    deliveryRevision: number;
    state: 'pending' | 'leased' | 'delivery_unknown';
    reconcileOnly: boolean;
    operation: 'apply_dsh_control' | 'apply_dsh_command' | 'prepare_dsh_slot';
  }>[];
  readonly authorizations: Readonly<{
    ownerDomains: readonly DshARecord[];
    publishedMandates: readonly DshARecord[];
    egressPolicies: readonly DshARecord[];
  }>;
  readonly pendingBaseline: boolean;
  readonly executionQualified: false;
}

export interface DshAssessmentRequestView {
  readonly schemaVersion: 1;
  readonly kind: 'dsh_assessment_request_v1';
  readonly attemptId: string;
  readonly storageScope: Readonly<{
    profileId: string;
    workspaceId: string;
  }>;
  readonly principalId: string;
  readonly authorityId: string;
  readonly authorityEpoch: number;
  readonly budgetAuthorityHash: string;
  readonly accountId: string;
  readonly mandate: Readonly<DshARecord>;
  readonly attempt: Readonly<DshARecord>;
  readonly input: Readonly<DshARecord>;
  readonly proof: Readonly<DshARecord>;
  readonly evidenceManifest: Readonly<DshARecord>;
  readonly model: Readonly<{
    modelId: string;
    promptVersion: string;
    ruleVersion: string;
    dataEgressPolicyRef: string;
  }>;
  readonly sourceSnapshotRefs: readonly string[];
  readonly tenantId: string;
  readonly mandateId: string;
  readonly mandateRevision: number;
  readonly authorizationEpoch: number;
  readonly inputId: string;
  readonly evidenceManifestHash: string;
  readonly modelId: string;
  readonly promptVersion: string;
  readonly ruleVersion: string;
  readonly dataEgressPolicyRef: string;
  readonly validUntil: number;
  readonly assessmentVersion: 1 | 2;
  readonly purpose: 'admission' | 'preview';
  readonly operationKey: string;
  readonly semanticPayloadHash: string;
  readonly maxAttempts: number;
  readonly deadline: number;
  readonly evidenceRefs: readonly string[];
  assertCurrent(): void;
  assertLocal(): void;
}

export interface DshDraftSourceBodyView {
  readonly command: Readonly<DshARecord>;
  readonly slot: Readonly<DshARecord>;
  readonly inputManifest: Readonly<DshARecord>;
  readonly bodies: readonly Readonly<{
    inputId: string;
    snapshotRef: string;
    objectKind: string;
    objectId: string;
    providerRevision: string;
    contentHash: string;
    title: string | null;
    body: string | null;
  }>[];
  readonly storageScope: Readonly<{
    profileId: string;
    workspaceId: string;
  }>;
  readonly tenantId: string;
  readonly mandateId: string;
  readonly mandateRevision: number;
  readonly authorizationEpoch: number;
  readonly budgetAuthorityHash: string;
  readonly accountId: string;
  readonly budgetReservation: DshClaimedCommandView['budgetReservation'];
  readonly ownerVersion: number;
  readonly modelId: string;
  readonly provider: string;
  readonly destinationRef: string;
  readonly dataEgressPolicyRef: string;
  readonly validUntil: number;
  readonly deadline: number;
  assertCurrent(): void;
  assertLocal(): void;
}

export interface DshUserBudgetAudience {
  readonly kind: 'main_dsh_user_budget_audience_v1';
  readonly storageScope: Readonly<{
    profileId: string;
    workspaceId: string;
  }>;
  readonly principalId: string;
  readonly tenantId: string;
  readonly mandateId: string;
  readonly mandateRevision: number;
  readonly authorizationEpoch: number;
  readonly authorityId: string;
  readonly issuerEpoch: number;
  readonly budgetAuthorityHash: string;
  readonly accountId: string;
  readonly headRevision: number;
  readonly publishedMandateRevision: number | null;
  assertCurrent(): void;
  assertLocal(): void;
}

export interface DshBudgetObservationAudience {
  readonly storageScope: Readonly<{
    profileId: string;
    workspaceId: string;
  }>;
  readonly tenantId: string;
  readonly mandateId: string;
  readonly mandateRevision: number;
  readonly authorizationEpoch: number;
  readonly budgetAuthorityHash: string;
  readonly accountId: string;
  readonly maxActiveWorks: number;
  readonly maxDraftRequestsPerWork: number;
  assertCurrent(): void;
  assertLocal(): void;
}

export interface DshAutoAdmissionWindowView {
  readonly window: FrozenAutoAdmissionWindow;
  readonly observationsEndAt: string;
  readonly qualification: 'operational-v1';
  readonly profile: 'freshness_operational_v1';
  readonly isolationMs: 300000;
  assertCurrent(): void;
  assertLocal(): void;
}

export interface DshDraftAdmissionRequestView {
  readonly storageScope: Readonly<{
    profileId: string;
    workspaceId: string;
  }>;
  readonly tenantId: string;
  readonly mandateId: string;
  readonly mandateRevision: number;
  readonly authorizationEpoch: number;
  readonly budgetAuthorityHash: string;
  readonly accountId: string;
  readonly bindingId: string;
  readonly generation: 1;
  readonly thread: Readonly<DshARecord>;
  readonly initialTokens: number;
  readonly initialCostMicros: number;
  readonly deadline: number;
  readonly maxActiveWorks: number;
  readonly maxDraftRequestsPerWork: number;
  readonly command: Readonly<{
    operationKey: string;
    semanticPayloadHash: string;
    assessmentRef: string;
    purpose: 'draft_admission' | 'draft_prepare';
  }>;
  assertCurrent(): void;
  assertLocal(): void;
}

export interface DshAdmissionPlan {
  readonly bindingId: string;
  readonly inputId: string;
  readonly proofVersion: number;
  readonly mandateId: string;
  readonly requestedVersion: 1 | 2;
  readonly expectedSelectionRevision: 0 | 1 | 2;
  readonly expectedBindingRevision: number;
  readonly attemptId: string | null;
  readonly candidateId: string | null;
  readonly disposition: 'assess' | 'evaluate' | 'reconcile' | 'review';
  assertCurrent(): void;
  assertLocal(): void;
}

export interface DshDomainMetadata {
  readonly schemaVersion: 1;
  readonly kind: 'main_dsh_domain_metadata';
  readonly storageScope: Readonly<{
    profileId: string;
    workspaceId: string;
  }>;
  readonly principalId: string;
  readonly authorityId: string;
  readonly authorityEpoch: number;
  readonly revision: number;
  readonly state: string;
  readonly budgetAuthorityHash: string;
  readonly budget: Readonly<{
    ownerId: string;
    accountId: string;
    unitProfile: 'dsh_budget_usd_micros_v1';
  }> | null;
}
