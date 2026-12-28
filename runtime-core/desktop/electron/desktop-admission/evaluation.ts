import { evaluateAdmission } from '../../../src/runtime/admission/evaluate.js';
import { DSH_ASSESSMENT_PROMPT_VERSION } from '../../../src/runtime/admission/assessment-output.js';
import { hashEvidenceManifest, hashSemanticAssessment, hashA2Data } from '../../../src/runtime/admission/hash.js';
import { parseA2Snapshot } from '../../../src/runtime/admission/parse.js';
import { instantMs, parseSemanticAssessment } from '../../../src/runtime/admission/parse.js';
import { readOriginalKSwarmDshReply } from '../kswarm-service.js';
import type { KSwarmDshReplyView } from '../../../src/runtime/conversation-activity/owned-kswarm-business.js';
import { readOriginalGithubSourceScanForAdmission } from '../dsh-github-source-scan.js';
import { parseGithubSourceScan } from '../../../src/runtime/multi-agent/dsh-github-source-storage.js';
import { localObject } from '../../../src/runtime/multi-agent/dsh-github-read-data.js';
import { readOriginalDshDraftAdmission, type DshBudgetObservationView } from '../harness-optimization-service.js';
import { readOriginalMainDshClock } from '../main-dsh-bootstrap-authority.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshSourceObjectIdentity } from '../dsh-source-object-head.js';
import {
  validateDshAStoredBody, dshAJson, dshAHash, dshAFields, dshAInputKey, dshAProof,
  dshAObservation, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aApply, aJsonParse, aPush, aInteger, aMinimum, ADate, aIso, aFail } from './intrinsics.js';
import type { AdmissionRuntime } from '../desktop-multi-agent-store.js';
import type { AdmissionRecords } from './records.js';
import type { AuthorityRecords } from './authority.js';
import type { AdmissionBaseline } from './baseline.js';
import type { FrozenSemanticAssessment } from './contracts.js';

type Dependencies = Pick<
  AdmissionRuntime & AdmissionRecords & AuthorityRecords & AdmissionBaseline,
  | 'owner' | 'source' | 'budgetBinding' | 'ownerBinding' | 'invokeSource' | 'get'
  | 'readData' | 'capturedGithubRow' | 'authorityBody' | 'currentAdmissionBaseline'
  | 'storedSourceScan'
>;

export function createAdmissionEvaluation({
  owner, source, budgetBinding, ownerBinding, invokeSource, get, readData, capturedGithubRow,
  authorityBody, currentAdmissionBaseline, storedSourceScan,
}: Dependencies) {
  function calculateAdmission(
    data: DshARecord,
    refs: { sourceScan?: object; ownerObservation?: object },
    budget: DshBudgetObservationView | undefined,
    workFund?: ReturnType<typeof readOriginalDshDraftAdmission>,
    metadataOnly = false,
    budgetCurrent = true,
  ) {
    dshAFields(data, [
      "schemaVersion",
      "bindingId",
      "inputId",
      "proofVersion",
      "mandateId",
      "candidateId",
      "expectedSelectionRevision",
      "expectedBindingRevision",
    ]);
    if (
      data.schemaVersion !== 1 ||
      typeof data.bindingId !== "string" ||
      typeof data.inputId !== "string" ||
      typeof data.mandateId !== "string" ||
      (data.candidateId !== null && typeof data.candidateId !== "string") ||
      !aInteger(data.proofVersion) ||
      aNumber(data.proofVersion) < 1 ||
      !aInteger(data.expectedSelectionRevision) ||
      aNumber(data.expectedSelectionRevision) < 0 ||
      !aInteger(data.expectedBindingRevision) ||
      aNumber(data.expectedBindingRevision) < 0
    )
      aFail("DSH_A_BASIS_INVALID");
    const basis = currentAdmissionBaseline(
        data.bindingId,
        data.mandateId,
        metadataOnly,
      ),
      scopeId = basis.domainRow.scope_id;
    const inputRow = get("SELECT * FROM dsh_a_inbox WHERE input_id=?", [
      data.inputId,
    ]);
    if (!inputRow) aFail("DSH_A_INPUT_NOT_FOUND");
    const input = readData("dsh_a_inbox", "input_id", data.inputId)!;
    validateDshAStoredBody("dsh_a_inbox", input);
    const envelope = input.envelope as DshARecord;
    if (
      (envelope.thread as DshARecord).sourceBindingId !== data.bindingId ||
      (envelope.kind !== "created" && envelope.kind !== "edited")
    )
      aFail("DSH_A_SOURCE_CONTROL_ONLY");
    const proofRow = get(
      "SELECT * FROM dsh_a_input_proofs WHERE input_id=? AND proof_version=?",
      [data.inputId, data.proofVersion],
    );
    if (!proofRow) aFail("DSH_A_PROOF_NOT_FOUND");
    const proof = captureIpcData(
      aJsonParse(proofRow.data_json as string),
    ) as DshARecord;
    validateDshAStoredBody("dsh_a_input_proofs", proof);
    if (
      proof.provenanceVersion !== data.proofVersion ||
      dshAHash(proof) !== proofRow.proof_hash ||
      (!metadataOnly &&
        dshAJson(proof.authScope) !==
          dshAJson((basis.configuration.binding as DshARecord).authScope))
    )
      aFail("DSH_A_PROOF_SCOPE_UNCONFIRMED");
    const projected = {
      ...envelope,
      schemaVersion: 1,
      inputId: data.inputId,
      authScope: proof.authScope,
      actorEvidence: proof.actorEvidence,
      actorEvidenceHash: proof.actorEvidenceHash,
      actorMappingVersion: proof.actorMappingVersion,
      provenanceVersion: proof.provenanceVersion,
      authorizationCheckedAt: proof.authorizationCheckedAt,
    };
    const head = readData(
      "dsh_a_object_heads",
      "object_id",
      dshSourceObjectIdentity(dshAObservation(envelope)),
    );
    if (!head) aFail("DSH_A_INPUT_NOT_CURRENT");
    const headState = head.state as DshARecord,
      current = headState.current as DshARecord | null;
    const headMatches = !(
      headState.freeze !== null ||
      !current ||
      current.objectKind !== envelope.objectKind ||
      current.objectId !== envelope.objectId ||
      current.providerRevision !== envelope.providerRevision ||
      current.contentHash !== envelope.contentHash
    );
    if (!metadataOnly && !headMatches) aFail("DSH_A_INPUT_NOT_CURRENT");
    if (!metadataOnly && !refs.sourceScan)
      aFail("DSH_A_SOURCE_PROOF_UNCONFIRMED");
    const scanView = metadataOnly
      ? null
      : (invokeSource(readOriginalGithubSourceScanForAdmission, undefined, [
          refs.sourceScan,
          source,
          owner,
          source,
        ]) as ReturnType<typeof readOriginalGithubSourceScanForAdmission>);
    const scan = scanView
      ? parseGithubSourceScan(scanView.data)
      : storedSourceScan(envelope.snapshotRef as string);
    let candidateMatches = false;
    for (let i = 0; i < scan.candidates.length; i++) {
      const candidate = scan.candidates[i]!,
        observed = candidate.envelope as DshARecord;
      if (
        "dsh-input:" + dshAInputKey(observed) === data.inputId &&
        dshAJson(dshAProof(observed)) === dshAJson(proof)
      )
        candidateMatches = true;
    }
    if (
      !metadataOnly &&
      (!candidateMatches ||
        scan.bindingId !== data.bindingId ||
        scan.bindingRevision !== basis.sourceBinding.revision)
    )
      aFail("DSH_A_SOURCE_PROOF_UNCONFIRMED");
    const snapshotRow = get(
      "SELECT * FROM dsh_a_source_snapshots WHERE snapshot_id=?",
      [envelope.snapshotRef],
    );
    if (!snapshotRow) aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
    const snapshot = capturedGithubRow(
        "dsh_a_source_snapshots",
        snapshotRow,
      ).data,
      object = localObject(snapshot.object);
    const entry = {
      inputId: data.inputId,
      objectKind: envelope.objectKind,
      objectId: envelope.objectId,
      revision: envelope.providerRevision,
      contentHash: envelope.contentHash,
      provenanceVersion: proof.provenanceVersion,
      actorEvidenceHash: proof.actorEvidenceHash,
      actorMappingVersion: proof.actorMappingVersion,
    };
    const evidenceRead = get(
      "SELECT * FROM dsh_a_source_reads WHERE attempt_id=?",
      [snapshot.readAttemptId],
    );
    if (!evidenceRead) aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
    const evidenceSource = capturedGithubRow(
      "dsh_a_source_reads",
      evidenceRead,
    ).data;
    const manifestCore = {
      schemaVersion: 1,
      thread: envelope.thread,
      entries: [entry],
      sourceSnapshotAt: evidenceSource.sourceSnapshotAt,
    };
    const manifest = {
      ...manifestCore,
      manifestHash: hashEvidenceManifest({
        ...manifestCore,
        manifestHash: "0".repeat(64),
      }),
    };
    let assessment: FrozenSemanticAssessment | null = null,
      candidate: DshARecord | null = null,
      attempt: DshARecord | null = null;
    if (data.candidateId !== null) {
      const candidateRow = get(
        "SELECT * FROM dsh_a_assessment_candidates WHERE scope_id=? AND candidate_id=?",
        [scopeId, data.candidateId],
      );
      if (!candidateRow) aFail("DSH_A_ASSESSMENT_NOT_FOUND");
      candidate = authorityBody("dsh_a_assessment_candidates", candidateRow);
      const attemptRow = get(
        "SELECT * FROM dsh_a_assessment_attempts WHERE scope_id=? AND attempt_id=?",
        [scopeId, candidate.attemptId],
      );
      if (!attemptRow) aFail("DSH_A_ASSESSMENT_NOT_FOUND");
      attempt = authorityBody("dsh_a_assessment_attempts", attemptRow);
      if (
        attempt.inputId !== data.inputId ||
        attempt.proofVersion !== data.proofVersion ||
        attempt.mandateId !== data.mandateId ||
        attempt.mandateRevision !== basis.mandate.revision ||
        candidate.evidenceManifestHash !== manifest.manifestHash ||
        dshAJson(attempt.evidenceManifest) !== dshAJson(manifest)
      )
        aFail("DSH_A_ASSESSMENT_BINDING_CONFLICT");
      const result = candidate.result as DshARecord;
      const final = {
        assessmentId: "dsh-assessment:" + candidate.outputHash,
        evidenceManifestHash: manifest.manifestHash,
        ruleVersion: candidate.ruleVersion,
        modelId: candidate.modelId,
        promptVersion: candidate.promptVersion,
        dataEgressPolicyRef: candidate.dataEgressPolicyRef,
        validUntil: aApply(aIso, new ADate(aNumber(candidate.validUntil)), []),
        assessmentHash: "0".repeat(64),
        assessmentVersion: candidate.assessmentVersion,
        purpose: candidate.purpose,
        decisive: true,
        suggestedIntent: result.suggestedIntent,
        evidenceRefs: result.evidenceRefs,
        uncertainty: result.uncertainty,
      };
      assessment = parseSemanticAssessment({
        ...final,
        assessmentHash: hashSemanticAssessment(final),
      });
    }
    const selectionRow = get(
      "SELECT * FROM dsh_a_selection_heads WHERE scope_id=? AND input_id=? AND mandate_id=?",
      [scopeId, data.inputId, data.mandateId],
    );
    const selectionRevision = selectionRow ? aNumber(selectionRow.revision) : 0;
    if (selectionRevision !== data.expectedSelectionRevision)
      aFail("DSH_A_SELECTION_CAS_CONFLICT");
    if (
      assessment &&
      ((assessment.assessmentVersion !== selectionRevision + 1 &&
        assessment.assessmentVersion !== selectionRevision) ||
        (assessment.assessmentVersion === 2 &&
          get(
            "SELECT command_id FROM dsh_a_command_outbox WHERE scope_id=? AND input_id=?",
            [scopeId, data.inputId],
          )))
    )
      aFail("DSH_A_ASSESSMENT_REPLACEMENT_FORBIDDEN");
    const workRow = get(
      "SELECT * FROM dsh_a_work_bindings WHERE scope_id=? AND stable_thread_key=? AND generation=1",
      [scopeId, dshAHash(envelope.thread)],
    );
    if (
      (workRow ? aNumber(workRow.revision) : 0) !== data.expectedBindingRevision
    )
      aFail("DSH_A_BINDING_CAS_CONFLICT");
    let bindingFact: unknown = { state: "known", value: { kind: "none" } },
      consumption: unknown = { state: "known", value: { kind: "none" } };
    if (workRow) {
      const binding = authorityBody("dsh_a_work_bindings", workRow);
      if (workRow.transport_kind === "reserved")
        bindingFact = { state: "known", value: { kind: "reserved", binding } };
      else if (metadataOnly && (!ownerBinding || !refs.ownerObservation)) {
        bindingFact = { state: "unknown", reason: "missing" };
        consumption = { state: "unknown", reason: "missing" };
      } else {
        if (!ownerBinding || !refs.ownerObservation)
          aFail("DSH_A_OWNER_BASIS_REQUIRED");
        const view = invokeSource(readOriginalKSwarmDshReply, undefined, [
          ownerBinding.service,
          ownerBinding.admission,
          refs.ownerObservation,
        ]) as KSwarmDshReplyView;
        invokeSource(view.assertKnown, undefined, [], true);
        invokeSource(view.assertCurrent, undefined, [], true);
        const output = captureIpcData(view.output) as DshARecord,
          observed = output.basis as DshARecord;
        if (
          view.operation !== "read_dsh_basis" ||
          output.ok !== true ||
          !observed ||
          dshAJson(view.scope) !== dshAJson(basis.scope)
        )
          aFail("DSH_A_OWNER_BASIS_REQUIRED");
        const control = observed.control as DshARecord,
          guard = observed.workGuard as DshARecord,
          receipt = observed.commandReceipt as DshARecord;
        if (
          control.projectId !== (binding.transport as DshARecord).ownerWorkId ||
          receipt.ownerWorkId !== control.projectId ||
          !aInteger(control.ownerVersion) ||
          aNumber(control.ownerVersion) < 1
        )
          aFail("DSH_A_OWNER_BASIS_CONFLICT");
        // Hydrate both versions from this same authenticated B snapshot. The
        // immutable A canonical binding/version and B original time stay fixed.
        const hydrated = {
          ...binding,
          transport: {
            ...(binding.transport as DshARecord),
            ownerVersion: control.ownerVersion,
          },
        };
        bindingFact = {
          state: "known",
          value: {
            kind: "bound",
            binding: hydrated,
            ownerVersion: control.ownerVersion,
            inputSetRevision: control.inputSetRevision,
            stopped: control.stopped,
            terminal: control.stopped,
            completionReached: control.completionLatch,
            generationClosed: control.generationClosed,
            workGuard: {
              scopeKey: guard.scopeKey,
              epoch: guard.epoch,
              revision: guard.revision,
              mode: guard.mode,
            },
          },
        };
        const ids = receipt.consumedInputIds as unknown[];
        for (let i = 0; i < ids.length; i++)
          if (ids[i] === data.inputId)
            consumption = {
              state: "known",
              value: {
                kind: "consumed",
                thread: envelope.thread,
                inputId: data.inputId,
                evidenceManifestHash: manifest.manifestHash,
                mandateId: data.mandateId,
                bindingId: binding.bindingId,
                ownerWorkId: receipt.ownerWorkId,
                ownerVersion: receipt.ownerVersion,
                inputSetRevision: receipt.inputSetRevision,
                operationKey: receipt.operationKey,
                semanticPayloadHash: receipt.semanticPayloadHash,
                receiptRef: receipt.id,
              },
            };
      }
    }
    const windowRow = get(
      "SELECT * FROM dsh_a_windows WHERE scope_id=? AND source_binding_id=? AND prefix_mode_hash=?",
      [scopeId, data.bindingId, basis.prefixModeHash],
    );
    const clock = invokeSource(readOriginalMainDshClock, undefined, [
      source,
      owner,
      source,
    ]) as ReturnType<typeof readOriginalMainDshClock>;
    let freshness: unknown = { state: "unknown", reason: "missing" };
    if (windowRow) {
      const window = authorityBody("dsh_a_windows", windowRow);
      if (
        clock.projection.state === "verified" &&
        window.clockDomain === clock.projection.domainId &&
        window.clockEpoch === clock.projection.qualificationEpoch &&
        window.configurationRevision === basis.configurationRow.revision &&
        window.mandateRevision === basis.mandate.revision &&
        envelope.providerOccurredAt &&
        envelope.providerTimeEvidenceRef
      )
        freshness = {
          state: "known",
          value: {
            window: window.window,
            inputId: data.inputId,
            evidenceManifestHash: manifest.manifestHash,
            eventTimeEvidenceRef: envelope.providerTimeEvidenceRef,
            eventOccurredAt: envelope.providerOccurredAt,
            attestationRef: "dsh-source-scan:" + scan.scanId,
            state:
              instantMs(envelope.providerOccurredAt as string) >
              instantMs((window.window as DshARecord).effectiveAt as string)
                ? "fresh"
                : "backlog",
          },
        };
    }
    const modes: DshARecord[] = [],
      policies: DshARecord[] = [],
      leaves: DshARecord[] = [],
      ownerIds: string[] = [];
    for (let i = 0; i < basis.modes.length; i++) {
      const row = basis.modes[i]!;
      aPush(modes, {
        identity: row.identity,
        scopeKey: row.scopeKey,
        epoch: row.epoch,
        revision: row.revision,
        mode: (row.value as DshARecord).mode,
      });
    }
    for (let i = 0; i < basis.policies.length; i++) {
      const row = basis.policies[i]!;
      aPush(policies, {
        identity: row.identity,
        scopeKey: row.scopeKey,
        axis: row.axis,
        epoch: row.epoch,
        revision: row.revision,
        allowed: (row.value as DshARecord).allowed,
      });
    }
    for (let i = 0; i < basis.leaves.length; i++) {
      const row = basis.leaves[i]!;
      aPush(leaves, {
        kind: row.axis,
        scopeKey: row.scopeKey,
        epoch: row.epoch,
        revision: row.revision,
        contentHash: hashA2Data([
          "dsh-authorization-leaf-v1",
          row.axis,
          row.ownerValue ?? row.value,
        ]),
      });
    }
    for (let i = 0; i < basis.mandate.ownerDomains.length; i++)
      aPush(ownerIds, basis.mandate.ownerDomains[i]!.domainId);
    const account = workFund ? workFund.status.account : budget?.status.account;
    if (
      account &&
      (!budgetBinding ||
        (workFund ? workFund.ownerId : budget!.ownerId) !==
          budgetBinding.binding.ownerId ||
        account.account_id !== basis.mandate.budgetRef ||
        account.mandate_id !== data.mandateId ||
        account.mandate_revision !== basis.mandate.revision ||
        account.authorization_epoch !== basis.mandate.authorizationEpoch ||
        (!metadataOnly && account.status !== "active") ||
        account.currency !== "USD" ||
        account.scale !== 6)
    )
      aFail("DSH_A_BUDGET_BINDING_CONFLICT");
    const limits = basis.mandate.limits,
      headroom =
        account && workFund
          ? {
              budgetRef: account.account_id,
              inputId: data.inputId,
              mandateId: data.mandateId,
              purpose: "draft",
              scopeRevision: account.revision,
              budgetPolicyVersion: "dsh-mandate-initial-work-fund-v1",
              requirementHash: dshAHash([
                "dsh-mandate-initial-work-fund-v1",
                basis.mandate,
              ]),
              remainingTokens: workFund.head.available_tokens,
              remainingCostMinor: workFund.head.available_cost,
              requiredMaxTokens: workFund.reservation.initial_tokens,
              requiredMaxCostMinor: workFund.reservation.initial_cost,
              currency: "USD",
              remainingActiveWorks: 1,
            }
          : account && budgetCurrent && budget?.status.workCapacity
            ? {
                budgetRef: account.account_id,
                inputId: data.inputId,
                mandateId: data.mandateId,
                purpose: "draft",
                scopeRevision: account.revision,
                budgetPolicyVersion: "dsh-mandate-initial-work-fund-v1",
                requirementHash: dshAHash([
                  "dsh-mandate-initial-work-fund-v1",
                  basis.mandate,
                ]),
                remainingTokens:
                  account.token_limit -
                  account.spent_tokens -
                  account.held_tokens,
                remainingCostMinor:
                  account.cost_limit - account.spent_cost - account.held_cost,
                requiredMaxTokens: aMinimum(
                  limits.maxTokens,
                  account.token_limit -
                    account.spent_tokens -
                    account.held_tokens,
                ),
                requiredMaxCostMinor: aMinimum(
                  limits.maxCostMinor,
                  account.cost_limit - account.spent_cost - account.held_cost,
                ),
                currency: "USD",
                remainingActiveWorks:
                  aMinimum(
                    limits.maxActiveWorks,
                    budget.status.workCapacity.maxActiveWorks,
                  ) > budget.status.workCapacity.activeWorks
                    ? aMinimum(
                        limits.maxActiveWorks,
                        budget.status.workCapacity.maxActiveWorks,
                      ) - budget.status.workCapacity.activeWorks
                    : 0,
              }
            : null;
    // The single slot above is this actual original-owner reservation's already
    // allocated slot. Unfunded proposals never claim an available work count.
    const boundSource = basis.configuration.binding as DshARecord,
      sourceAuth = basis.leaves[0]!.value as DshARecord;
    let parent = object;
    for (let i = 0; i < scan.snapshots.length; i++)
      if (
        scan.snapshots[i]!.object.objectKind === "issue" &&
        scan.snapshots[i]!.object.issueId ===
          (envelope.thread as DshARecord).threadId
      )
        parent = scan.snapshots[i]!.object;
    const raw = {
      schemaVersion: 1,
      policyVersion: "github_issue_draft_v1/a2-evaluator-v1",
      use: "admission",
      purpose: "admission",
      storageScope: basis.scope,
      principalId: basis.domain.principalId,
      input: {
        envelope: projected,
        inputUtf8Bytes: Buffer.byteLength(dshAJson(object), "utf8"),
        evidence: { state: "known", value: manifest },
      },
      source: {
        state: "known",
        value: {
          binding: {
            sourceBindingId: data.bindingId,
            tenantId: (envelope.thread as DshARecord).tenantId,
            workspaceId: (envelope.thread as DshARecord).workspaceId,
            provider: "github",
            repositoryId: (envelope.thread as DshARecord).repositoryId,
            activeAuthScope: boundSource.authScope,
            version: boundSource.sourceBindingVersion,
          },
          credential:
            basis.sourceBinding.status === "active" ? "active" : "revoked",
          credentialRevision: (boundSource.authScope as DshARecord)
            .credentialEpoch,
          authAttestationRef: sourceAuth.attestationRef,
          provenance:
            basis.sourceBinding.status === "active" ? "verified" : "revoked",
          provenanceVersion: proof.provenanceVersion,
          actorMapping: "verified",
          actorMappingVersion: proof.actorMappingVersion,
          evidenceHeads: [
            {
              ...entry,
              headHash: dshAHash(head),
              proofHash: proofRow.proof_hash,
              state: headMatches
                ? "current"
                : headState.freeze !== null
                  ? "conflict"
                  : "superseded",
            },
          ],
        },
      },
      labels: {
        state: "known",
        value: {
          repositoryId: parent.repositoryId,
          threadId: parent.issueId,
          revision: basis.sourceBinding.revision,
          labelIds: parent.labelIds,
        },
      },
      mandate: { state: "known", value: basis.projection },
      controls: {
        state: "known",
        value: {
          prefixModes: modes,
          prefixPolicies: policies,
          leaves,
          confirmedOwnerDomains: ownerIds,
          ownerDomainsHash: basis.mandate.ownerDomainsHash,
          baseline: basis.baselineConfirmed ? "confirmed" : "pending",
        },
      },
      budget: {
        assessment: { state: "unknown", reason: "missing" },
        draft: headroom
          ? { state: "known", value: headroom }
          : { state: "unknown", reason: "missing" },
      },
      egress: {
        state: "known",
        value: {
          policyRef: basis.egress.policyRef,
          revision: basis.leaves[2]!.revision,
          epoch: basis.egress.epoch,
          policyHash: basis.leaves[2]!.policyHash,
          provider: basis.egress.provider,
          destinationRef: basis.egress.destinationRef,
          purposes: basis.egress.purposes,
          executionProfile: "model_text_only_v1",
          decision: basis.egress.enabled ? "allow" : "deny",
          baseline: "confirmed",
        },
      },
      binding: bindingFact,
      consumption,
      selection: {
        state: "known",
        value: assessment
          ? {
              kind: "selected",
              value: {
                inputId: data.inputId,
                mandateId: data.mandateId,
                mandateRevision: basis.mandate.revision,
                assessmentVersion: assessment.assessmentVersion,
                assessmentId: assessment.assessmentId,
                assessmentHash: assessment.assessmentHash,
              },
            }
          : { kind: "none" },
      },
      assessment,
      freshness,
      modelPolicy: {
        modelId: assessment?.modelId ?? (basis.egress.modelIds as string[])[0],
        promptVersion: DSH_ASSESSMENT_PROMPT_VERSION,
        ruleVersion: basis.mandate.ruleVersion,
        assessmentProfile: "model_text_only_v1",
        negativeHintPolicy: "uncertainty-negative-v1",
      },
      clock: clock.projection,
    };
    const snapshotValue = parseA2Snapshot(raw),
      suggestion = evaluateAdmission(snapshotValue);
    return {
      basis,
      input,
      proof,
      head,
      scanView,
      clock,
      manifest,
      assessment,
      candidate,
      attempt,
      workRow,
      snapshot: snapshotValue,
      suggestion,
    };
  }

  return { calculateAdmission };
}

export type AdmissionEvaluation = ReturnType<typeof createAdmissionEvaluation>;
