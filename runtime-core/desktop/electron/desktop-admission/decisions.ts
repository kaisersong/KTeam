import {
  buildDshAdmissionOwnerCommand, type DshAdmissionOwnerCommandInput,
} from '../../../src/runtime/multi-agent/dsh-admission-owner-command.js';
import { instantMs } from '../../../src/runtime/admission/parse.js';
import { dshAJson, dshAHash, type DshARecord } from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aApply, aPush, aMinimum, ADate, aIso, aFail } from './intrinsics.js';
import type { AdmissionRuntime } from '../desktop-multi-agent-store.js';
import type { AuthorityRecords } from './authority.js';
import type { AdmissionEvaluation } from './evaluation.js';

type Dependencies = Pick<
  AdmissionRuntime & AuthorityRecords & AdmissionEvaluation,
  | 'writeOperation' | 'get' | 'authorityWrite' | 'authorityBody' | 'calculateAdmission'
>;

export function createAdmissionDecisions({
  writeOperation, get, authorityWrite, authorityBody, calculateAdmission,
}: Dependencies) {
  function admissionCommand(
    calculation: ReturnType<typeof calculateAdmission>,
    reservationId: string,
  ) {
    const { basis, snapshot, assessment } = calculation;
    if (
      !assessment ||
      snapshot.freshness.state !== "known" ||
      snapshot.binding.state !== "known"
    )
      aFail("DSH_A_COMMAND_BASIS_REQUIRED");
    let workOwner: (typeof basis.mandate.ownerDomains)[number] | undefined;
    for (let i = 0; i < basis.mandate.ownerDomains.length; i++)
      if (basis.mandate.ownerDomains[i]!.kind === "work") {
        if (workOwner) aFail("DSH_A_OWNER_DOMAIN_CONFLICT");
        workOwner = basis.mandate.ownerDomains[i];
      }
    if (!workOwner) aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
    const policies: DshARecord[] = [],
      leaves: DshARecord[] = [],
      modes: DshARecord[] = [];
    const ownerControl = (head: DshARecord) => {
      const row = get(
        "SELECT * FROM dsh_a_control_domain_receipts WHERE scope_id=? AND operation_id=? AND owner_domain=?",
        [basis.domainRow.scope_id, head.operationId, workOwner.domainId],
      );
      if (!row) aFail("DSH_A_BASELINE_UNCONFIRMED");
      const control = authorityBody("dsh_a_control_domain_receipts", row)
        .ownerControl as DshARecord;
      if (
        !control ||
        control.id !== head.controlId ||
        control.epoch !== head.epoch
      )
        aFail("DSH_A_CONTROL_RECEIPT_CONFLICT");
      return control;
    };
    for (let i = 0; i < basis.modes.length; i++) {
      const head = basis.modes[i]!,
        control = ownerControl(head);
      aPush(modes, { scopeKey: head.scopeKey, epoch: head.epoch });
      aPush(policies, {
        scopeKey: head.scopeKey,
        axis: "mode",
        epoch: head.epoch,
        canonicalHash: control.canonicalHash,
        controlRevision: control.revision,
      });
      // Original B references are prefix-major, with the five fixed axes at
      // each prefix. The mode-only window hash remains its separate 5 rows.
      const axes = ["mandate", "egress", "privacy", "readonly"];
      for (let j = 0; j < axes.length; j++) {
        const policy = basis.policies[i * axes.length + j];
        if (
          !policy ||
          policy.scopeKey !== head.scopeKey ||
          policy.axis !== axes[j]
        )
          aFail("DSH_A_CONTROL_RECEIPT_CONFLICT");
        const actual = ownerControl(policy);
        aPush(policies, {
          scopeKey: policy.scopeKey,
          axis: policy.axis,
          epoch: policy.epoch,
          canonicalHash: actual.canonicalHash,
          controlRevision: actual.revision,
        });
      }
    }
    for (let i = 0; i < basis.leaves.length; i++) {
      const head = basis.leaves[i]!,
        control = ownerControl(head);
      aPush(leaves, {
        id: control.id,
        epoch: control.epoch,
        canonicalHash: control.canonicalHash,
        controlRevision: control.revision,
      });
    }
    const bound =
      snapshot.binding.value.kind === "bound" ? snapshot.binding.value : null;
    if (snapshot.binding.value.kind === "reserved")
      aFail("DSH_A_BINDING_PENDING");
    const bindingId = bound
      ? bound.binding.bindingId
      : "dsh-work-binding:" +
        dshAHash([
          "dsh-a-work-binding-v1",
          basis.scope,
          snapshot.input.envelope.thread,
          1,
        ]);
    const target = bound
      ? {
          ownerWorkId:
            bound.binding.transport.kind === "bound"
              ? bound.binding.transport.ownerWorkId
              : "",
          ownerVersion: bound.ownerVersion,
        }
      : null;
    const authority = {
      mandateId: basis.mandate.mandateId,
      mandateRevision: basis.mandate.revision,
      authorizationEpoch: basis.mandate.authorizationEpoch,
      admissionWindowRef: snapshot.freshness.value.window.windowId,
      freshnessAttestationRef: snapshot.freshness.value.attestationRef,
      authorityValidUntil: aApply(
        aIso,
        new ADate(
          aMinimum(
            instantMs(basis.mandate.validUntil),
            instantMs(basis.egress.validUntil as string),
          ),
        ),
        [],
      ) as string,
      executionDeadline:
        bound && bound.binding.transport.kind === "bound"
          ? bound.binding.transport.workExecutionDeadline
          : basis.mandate.limits.executionDeadline,
      executionProfile: "model_text_only_v1",
      modeGuards: modes,
      controlGuards: { policies, leaves },
      workGuard: bound
        ? {
            scopeKey: bound.workGuard.scopeKey,
            epoch: bound.workGuard.epoch,
            revision: bound.workGuard.revision,
          }
        : null,
      egressGuard: {
        policyRef: basis.egress.policyRef as string,
        epoch: basis.egress.epoch as number,
        policyHash: basis.leaves[2]!.policyHash as string,
      },
      freshness: {
        window: snapshot.freshness.value.window as unknown as DshARecord,
        eventTimeEvidenceRef: snapshot.freshness.value.eventTimeEvidenceRef,
        attestationRef: snapshot.freshness.value.attestationRef,
      },
    };
    const attemptId =
      "dsh-a-owner-command:" +
      dshAHash([
        "dsh-a-owner-command-v1",
        basis.scope,
        bindingId,
        snapshot.input.envelope.inputId,
        assessment.assessmentHash,
        target,
      ]);
    const attestationRef =
      "dsh-a-manifest-link:" +
      dshAHash(["dsh-a-manifest-link-v1", attemptId, calculation.manifest]);
    const input = {
      scope: basis.scope,
      thread: snapshot.input.envelope.thread,
      bindingId,
      generation: 1,
      action: bound ? "append_input" : "create_work",
      input: snapshot.input.envelope,
      inputId: snapshot.input.envelope.inputId,
      evidenceManifest:
        snapshot.input.evidence.state === "known"
          ? snapshot.input.evidence.value
          : undefined,
      assessment,
      authority,
      target,
      budgetReservationRef: reservationId,
      attestationRef,
      attemptId,
    } as unknown as DshAdmissionOwnerCommandInput;
    return {
      ...buildDshAdmissionOwnerCommand(input),
      bindingId,
      ownerDomain: workOwner.domainId,
    };
  }

  function persistAdmissionDecision(
    calculation: ReturnType<typeof calculateAdmission>,
    data: DshARecord,
  ) {
    const { basis, snapshot, suggestion, assessment, candidate, attempt } =
      calculation;
    if (suggestion.kind !== "admission_suggestion")
      aFail("DSH_A_FORMAL_DECISION_REQUIRED");
    const scopeId = basis.domainRow.scope_id,
      inputId = snapshot.input.envelope.inputId,
      mandateId = basis.mandate.mandateId;
    let selected: DshARecord | null = null;
    if (assessment && candidate && attempt) {
      const final = {
        schemaVersion: 1,
        scopeId,
        assessment,
        candidateId: candidate.candidateId,
        attemptId: attempt.attemptId,
      };
      const existingFinal = get(
        "SELECT * FROM dsh_a_assessments WHERE scope_id=? AND attempt_id=?",
        [scopeId, attempt.attemptId],
      );
      if (existingFinal) {
        if (
          existingFinal.assessment_hash !== assessment.assessmentHash ||
          existingFinal.candidate_id !== candidate.candidateId ||
          existingFinal.data_json !== dshAJson(final)
        )
          aFail("DSH_A_ASSESSMENT_SELECTION_CONFLICT");
      } else
        authorityWrite(
          "dsh_a_assessments",
          { scope_id: scopeId, assessment_id: assessment.assessmentId },
          {
            candidate_id: candidate.candidateId,
            attempt_id: attempt.attemptId,
            assessment_hash: assessment.assessmentHash,
          },
          final,
        );
      const priorHead = get(
        "SELECT * FROM dsh_a_selection_heads WHERE scope_id=? AND input_id=? AND mandate_id=?",
        [scopeId, inputId, mandateId],
      );
      const oldSelection = priorHead
        ? authorityBody("dsh_a_selection_heads", priorHead)
        : null;
      selected = {
        schemaVersion: 1,
        scopeId,
        inputId,
        mandateId,
        mandateRevision: basis.mandate.revision,
        assessmentVersion: assessment?.assessmentVersion ?? null,
        assessmentId: assessment.assessmentId,
        assessmentHash: assessment.assessmentHash,
        previousSelectionHash: oldSelection
          ? dshAHash(oldSelection)
          : "0".repeat(64),
      };
      const old = get(
        "SELECT * FROM dsh_a_selections WHERE scope_id=? AND input_id=? AND mandate_id=? AND assessment_version=?",
        [scopeId, inputId, mandateId, assessment.assessmentVersion],
      );
      if (old) {
        const original = authorityBody("dsh_a_selections", old);
        selected = original;
        if (
          original.assessmentId !== assessment.assessmentId ||
          original.assessmentHash !== assessment.assessmentHash
        )
          aFail("DSH_A_ASSESSMENT_SELECTION_CONFLICT");
      } else {
        if (
          assessment.assessmentVersion !==
            aNumber(data.expectedSelectionRevision) + 1 ||
          (assessment.assessmentVersion === 2 &&
            get(
              "SELECT command_id FROM dsh_a_command_outbox WHERE scope_id=? AND input_id=?",
              [scopeId, inputId],
            ))
        )
          aFail("DSH_A_ASSESSMENT_REPLACEMENT_FORBIDDEN");
        authorityWrite(
          "dsh_a_selections",
          {
            scope_id: scopeId,
            input_id: inputId,
            mandate_id: mandateId,
            assessment_version: assessment?.assessmentVersion ?? null,
          },
          {
            assessment_id: assessment.assessmentId,
            previous_selection_hash: selected.previousSelectionHash,
          },
          selected,
        );
        const previous = writeOperation.kind;
        writeOperation.kind = "selection";
        try {
          authorityWrite(
            "dsh_a_selection_heads",
            { scope_id: scopeId, input_id: inputId, mandate_id: mandateId },
            {
              revision: assessment.assessmentVersion,
              assessment_version: assessment?.assessmentVersion ?? null,
            },
            selected,
            Boolean(priorHead),
          );
        } finally {
          writeOperation.kind = previous;
        }
      }
    }
    const decisionId =
      "dsh-decision:" +
      dshAHash([
        "dsh-a-decision-v1",
        scopeId,
        inputId,
        mandateId,
        basis.mandate.revision,
        suggestion.evaluatedSnapshotHash,
      ]);
    const decision = {
      schemaVersion: 1,
      scopeId,
      decisionId,
      inputId,
      mandateId,
      mandateRevision: basis.mandate.revision,
      policyVersion: snapshot.policyVersion,
      evaluatedSnapshotHash: suggestion.evaluatedSnapshotHash,
      assessmentVersion: assessment?.assessmentVersion ?? null,
      suggestion,
    };
    const oldDecision = get(
      "SELECT * FROM dsh_a_decisions WHERE scope_id=? AND decision_id=?",
      [scopeId, decisionId],
    );
    if (oldDecision) {
      if (oldDecision.data_json !== dshAJson(decision))
        aFail("DSH_A_DECISION_CONFLICT");
    } else
      authorityWrite(
        "dsh_a_decisions",
        { scope_id: scopeId, decision_id: decisionId },
        {
          input_id: inputId,
          mandate_id: mandateId,
          policy_version: snapshot.policyVersion,
          mandate_revision: basis.mandate.revision,
          evaluated_snapshot_hash: suggestion.evaluatedSnapshotHash,
          assessment_version: assessment?.assessmentVersion ?? null,
          supersedes_decision_id: null,
        },
        decision,
      );

    return { scopeId, inputId, mandateId, decisionId, decision, selected };
  }

  return { admissionCommand, persistAdmissionDecision };
}

export type AdmissionDecisions = ReturnType<typeof createAdmissionDecisions>;
