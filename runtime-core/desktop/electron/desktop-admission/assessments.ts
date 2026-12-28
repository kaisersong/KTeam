import { readOriginalDshAssessmentResult } from '../main-dsh-model-source.js';
import { DSH_ASSESSMENT_PROMPT_VERSION } from '../../../src/runtime/admission/assessment-output.js';
import { hashEvidenceManifest } from '../../../src/runtime/admission/hash.js';
import { instantMs } from '../../../src/runtime/admission/parse.js';
import { parseDshEgressPolicy } from '../../../src/runtime/multi-agent/dsh-egress-policy-data.js';
import { parseMandateProjection } from '../../../src/runtime/admission/parse.js';
import { readOriginalGithubSourceScanForAdmission } from '../dsh-github-source-scan.js';
import { readOriginalDshAdmissionReferences } from '../main-dsh-bootstrap-authority.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshSourceObjectIdentity } from '../dsh-source-object-head.js';
import {
  validateDshAStoredBody, dshAJson, dshAHash, dshAFields, dshAInputKey, dshAObservation,
  type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { assertStandardIpcPromise } from '../../../src/runtime/verification/native-ipc-promise.js';
import { aNumber, aApply, aPromise, aJsonParse, aInteger, aMinimum, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'pending' | 'extendGuard' | 'wake' | 'retain' | 'local'
  | 'invokeSource' | 'get' | 'all' | 'requireProfile' | 'readData' | 'authorityWrite'
  | 'body'
>;

export function createAssessmentActions({
  owner, source, pending, extendGuard, wake, retain, local, invokeSource, get, all,
  requireProfile, readData, authorityWrite, body,
}: Dependencies) {
  return {
    reserveAssessment(frame: object, context: unknown) {
      return body(frame, "assessment_reserve", context, (data) => {
        requireProfile();
        dshAFields(data, [
          "schemaVersion",
          "bindingId",
          "inputId",
          "proofVersion",
          "mandateId",
          "requestedVersion",
          "expectedSelectionRevision",
        ]);
        if (
          data.schemaVersion !== 1 ||
          typeof data.bindingId !== "string" ||
          typeof data.inputId !== "string" ||
          typeof data.mandateId !== "string" ||
          !aInteger(data.proofVersion) ||
          aNumber(data.proofVersion) < 1 ||
          (data.requestedVersion !== 1 && data.requestedVersion !== 2) ||
          (data.expectedSelectionRevision !== 0 &&
            data.expectedSelectionRevision !== 1)
        )
          aFail("DSH_A_ASSESSMENT_INVALID");
        const input = readData("dsh_a_inbox", "input_id", data.inputId);
        if (!input) aFail("DSH_A_INPUT_NOT_FOUND");
        const envelope = input.envelope as DshARecord,
          thread = envelope.thread as DshARecord;
        if (envelope.kind !== "created" && envelope.kind !== "edited")
          aFail("DSH_A_SOURCE_CONTROL_ONLY");
        const refs = invokeSource(
          readOriginalDshAdmissionReferences,
          undefined,
          [source, frame, "assessment_reserve"],
        ) as { sourceScan?: object };
        if (!refs.sourceScan) aFail("DSH_A_ASSESSMENT_SOURCE_REQUIRED");
        const sourceView = invokeSource(
          readOriginalGithubSourceScanForAdmission,
          undefined,
          [refs.sourceScan, source, owner, source],
        ) as ReturnType<typeof readOriginalGithubSourceScanForAdmission>;
        extendGuard(() => {
          invokeSource(sourceView.assertCurrent, undefined, [], true);
        }, 'required');
        const sourceData = sourceView.data as unknown as DshARecord;
        let matches = false;
        for (
          let i = 0;
          i < (sourceData.candidates as DshARecord[]).length;
          i++
        ) {
          const candidate = (sourceData.candidates as DshARecord[])[i]!,
            observed = candidate.envelope as DshARecord;
          if (
            "dsh-input:" + dshAInputKey(observed) === data.inputId &&
            dshAJson(observed) === dshAJson(envelope) &&
            (observed.actorEvidence as DshARecord).kind !== "unknown"
          )
            matches = true;
        }
        if (!matches) aFail("DSH_A_ASSESSMENT_SOURCE_REQUIRED");
        if (thread.sourceBindingId !== data.bindingId)
          aFail("DSH_A_INPUT_NOT_FOUND");
        const sourceBinding = readData(
          "dsh_a_source_bindings",
          "binding_id",
          data.bindingId,
        );
        if (!sourceBinding || sourceBinding.status !== "active")
          aFail("DSH_A_SOURCE_BINDING_CLOSED");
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
          proof.provenanceVersion !== proofRow.proof_version ||
          proofRow.proof_hash !== dshAHash(proof)
        )
          aFail("DSH_A_PROOF_CONFLICT");
        const head = readData(
          "dsh_a_object_heads",
          "object_id",
          dshSourceObjectIdentity(dshAObservation(envelope)),
        );
        const state = head?.state as DshARecord | undefined,
          current = state?.current as DshARecord | undefined;
        if (
          !head ||
          !state ||
          state.freeze !== null ||
          !current ||
          current.providerRevision !== envelope.providerRevision ||
          current.contentHash !== envelope.contentHash
        )
          aFail("DSH_A_INPUT_NOT_CURRENT");
        const configured = get(
          "SELECT c.scope_id FROM dsh_a_source_configurations c JOIN dsh_a_source_configuration_heads h ON h.binding_id=c.binding_id AND h.revision=c.revision WHERE c.binding_id=?",
          [data.bindingId],
        );
        if (!configured) aFail("DSH_A_SOURCE_CONFIG_REQUIRED");
        const domainRow = get("SELECT * FROM dsh_a_domains WHERE scope_id=?", [
          configured.scope_id,
        ]);
        if (!domainRow) aFail("DSH_A_DOMAIN_REQUIRED");
        const mandateHead = get(
          "SELECT * FROM dsh_a_mandate_heads WHERE scope_id=? AND mandate_id=?",
          [domainRow.scope_id, data.mandateId],
        );
        if (!mandateHead) aFail("DSH_A_MANDATE_REQUIRED");
        const mandateRow = get(
          "SELECT data_json FROM dsh_a_mandates WHERE scope_id=? AND mandate_id=? AND mandate_revision=?",
          [domainRow.scope_id, data.mandateId, mandateHead.mandate_revision],
        )!;
        const projection = parseMandateProjection(
            (
              captureIpcData(
                aJsonParse(mandateRow.data_json as string),
              ) as DshARecord
            ).projection,
          ),
          mandate = projection.document;
        if (
          mandate.sourceBindingId !== data.bindingId ||
          mandate.status !== "active"
        )
          aFail("DSH_A_MANDATE_SCOPE");
        const selected = get(
          "SELECT revision FROM dsh_a_selection_heads WHERE scope_id=? AND input_id=? AND mandate_id=?",
          [domainRow.scope_id, data.inputId, data.mandateId],
        );
        if (
          (selected ? aNumber(selected.revision) : 0) !==
            data.expectedSelectionRevision ||
          (data.requestedVersion === 1 && selected) ||
          (data.requestedVersion === 2 &&
            (!selected || selected.revision !== 1))
        )
          aFail("DSH_A_SELECTION_CAS_CONFLICT");
        if (
          data.requestedVersion === 2 &&
          get(
            "SELECT command_id FROM dsh_a_command_outbox WHERE scope_id=? AND input_id=?",
            [domainRow.scope_id, data.inputId],
          )
        )
          aFail("DSH_A_ASSESSMENT_REPLACEMENT_FORBIDDEN");
        const egressRows = all(
          "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND record_kind='leaf' AND axis_or_leaf='egress'",
          [domainRow.scope_id],
        );
        let policy: DshARecord | undefined;
        for (let i = 0; i < egressRows.length; i++) {
          const e = captureIpcData(
              aJsonParse(egressRows[i]!.data_json as string),
            ) as DshARecord,
            identity = e.identity as DshARecord;
          if (
            identity.sourceBindingId === data.bindingId &&
            identity.mandateId === data.mandateId &&
            (e.value as DshARecord).policyRef === mandate.dataEgressPolicyRef
          )
            policy = parseDshEgressPolicy(e.value);
        }
        if (!policy || policy.enabled !== true) aFail("DSH_A_EGRESS_REQUIRED");
        const snapshots = get(
          "SELECT data_json FROM dsh_a_source_snapshots WHERE snapshot_id=?",
          [envelope.snapshotRef],
        );
        let snapshotAt = envelope.receivedAt as string;
        if (snapshots) {
          const snap = captureIpcData(
              aJsonParse(snapshots.data_json as string),
            ) as DshARecord,
            read = get(
              "SELECT data_json FROM dsh_a_source_reads WHERE attempt_id=?",
              [snap.readAttemptId],
            );
          if (read)
            snapshotAt = (
              captureIpcData(aJsonParse(read.data_json as string)) as DshARecord
            ).sourceSnapshotAt as string;
        }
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
        const manifestBase = {
            schemaVersion: 1,
            thread,
            entries: [entry],
            sourceSnapshotAt: snapshotAt,
          },
          manifest = {
            ...manifestBase,
            manifestHash: hashEvidenceManifest({
              ...manifestBase,
              manifestHash: "0".repeat(64),
            }),
          };
        const basisHash = dshAHash([
          "dsh-a-input-basis-v1",
          {
            inputId: data.inputId,
            inputKey: dshAInputKey(envelope),
            proofVersion: data.proofVersion,
            proofHash: proofRow.proof_hash,
            headId: dshSourceObjectIdentity(dshAObservation(envelope)),
            headRevision: head.revision,
            headHash: dshAHash(head),
            bindingId: data.bindingId,
            bindingRevision: sourceBinding.revision,
          },
        ]);
        const attemptId =
          "dsh-assessment-attempt:" +
          dshAHash([
            "dsh-a-assessment-attempt-v1",
            domainRow.scope_id,
            data.inputId,
            data.mandateId,
            data.requestedVersion,
          ]);
        const operationKey =
          "dsh-assessment-operation:" +
          dshAHash([
            "dsh-a-assessment-operation-v1",
            domainRow.scope_id,
            data.inputId,
            data.mandateId,
            data.requestedVersion,
          ]);
        const validUntil = aMinimum(
          instantMs(mandate.validUntil),
          instantMs(policy.validUntil as string),
        );
        const modelPolicy = {
          modelId: (policy.modelIds as string[])[0],
          promptVersion: DSH_ASSESSMENT_PROMPT_VERSION,
          ruleVersion: mandate.ruleVersion,
          assessmentProfile: "model_text_only_v1",
          negativeHintPolicy: "uncertainty-negative-v1",
        };
        const value = {
          schemaVersion: 1,
          scopeId: domainRow.scope_id,
          attemptId,
          inputId: data.inputId,
          bindingId: data.bindingId,
          proofVersion: data.proofVersion,
          mandateId: data.mandateId,
          mandateRevision: mandate.revision,
          assessmentVersion: data.requestedVersion,
          previousSelectionRevision: data.expectedSelectionRevision,
          basisHash,
          evidenceManifest: manifest,
          modelPolicy,
          sourceSnapshotRefs: [envelope.snapshotRef],
          purpose: "admission",
          operationKey,
          semanticPayloadHash: dshAHash([
            "dsh-a-assessment-request-v1",
            basisHash,
            manifest,
            modelPolicy,
            mandate.revision,
          ]),
          maxAttempts: 2,
          deadline: aMinimum(
            validUntil,
            instantMs(mandate.limits.executionDeadline),
          ),
          validUntil,
          evidenceRefs: [data.inputId],
        };
        const old = get(
          "SELECT data_json FROM dsh_a_assessment_attempts WHERE scope_id=? AND input_id=? AND mandate_id=? AND assessment_version=?",
          [
            domainRow.scope_id,
            data.inputId,
            data.mandateId,
            data.requestedVersion,
          ],
        );
        if (old) {
          if (old.data_json !== dshAJson(value))
            aFail("DSH_A_ASSESSMENT_CONFLICT");
          return { ok: true, attempt: value, replayed: true };
        }
        // This bounded durable intent grants no body/model/network authority.
        // Actual Root/budget reservation belongs to ModelSource after body read.
        authorityWrite(
          "dsh_a_assessment_attempts",
          {
            scope_id: domainRow.scope_id,
            input_id: data.inputId,
            mandate_id: data.mandateId,
            assessment_version: data.requestedVersion,
          },
          {
            attempt_id: attemptId,
            proof_version: data.proofVersion,
            mandate_revision: mandate.revision,
            previous_selection_revision: data.expectedSelectionRevision,
          },
          value,
        );
        return { ok: true, attempt: value };
      });
    },
    async importAssessmentCandidate(frame: object, context: unknown) {
      local();
      const invocation = {};
      pending.add(invocation);
      let result:
        | ReturnType<typeof readOriginalDshAssessmentResult>
        | undefined;
      try {
        body(
          frame,
          "assessment_result",
          context,
          (data) => {
            requireProfile();
            dshAFields(data, ["attemptId"]);
            if (typeof data.attemptId !== "string")
              aFail("DSH_A_ASSESSMENT_NOT_FOUND");
            const refs = invokeSource(
              readOriginalDshAdmissionReferences,
              undefined,
              [source, frame, "assessment_result"],
            ) as { modelAttempt?: object };
            if (!refs.modelAttempt) aFail("DSH_A_MODEL_RESULT_REQUIRED");
            result = invokeSource(readOriginalDshAssessmentResult, undefined, [
              refs.modelAttempt,
              owner,
              source,
              data.attemptId,
            ]) as ReturnType<typeof readOriginalDshAssessmentResult>;
            return { ok: true };
          },
          "snapshot",
        );
        const known = aApply(result!.waitKnown, undefined, []);
        retain(known, aPromise(known) ? "promise" : "unknown");
        assertStandardIpcPromise(known, "DSH_A_MODEL_RESULT_UNCONFIRMED");
        await (known as Promise<void>);
        return body(frame, "assessment_result", context, (data) => {
          requireProfile();
          dshAFields(data, ["attemptId"]);
          const view = result!;
          invokeSource(view.assertKnown, undefined, [], true);
          invokeSource(view.assertLocal, undefined, [], true);
          const row = get(
            "SELECT * FROM dsh_a_assessment_attempts WHERE attempt_id=?",
            [view.attemptId],
          );
          if (!row) aFail("DSH_A_ASSESSMENT_NOT_FOUND");
          const attempt = captureIpcData(
              aJsonParse(row.data_json as string),
            ) as DshARecord,
            policy = attempt.modelPolicy as DshARecord,
            manifest = attempt.evidenceManifest as DshARecord;
          if (
            view.attemptId !== data.attemptId ||
            view.modelId !== policy.modelId ||
            view.promptVersion !== policy.promptVersion ||
            view.ruleVersion !== policy.ruleVersion ||
            view.evidenceManifestHash !== manifest.manifestHash ||
            view.assessmentVersion !== row.assessment_version ||
            view.validUntil !== attempt.validUntil ||
            view.purpose !== attempt.purpose
          )
            aFail("DSH_A_MODEL_RESULT_CONFLICT");
          const raw = captureIpcData(view.result),
            outputHash = dshAHash([
              "dsh-a-assessment-candidate-v1",
              view.attemptId,
              raw,
            ]),
            candidateId = "dsh-assessment-candidate:" + outputHash;
          const candidate = {
            schemaVersion: 1,
            scopeId: row.scope_id,
            candidateId,
            attemptId: view.attemptId,
            outputHash,
            result: raw,
            modelId: view.modelId,
            promptVersion: view.promptVersion,
            ruleVersion: view.ruleVersion,
            evidenceManifestHash: view.evidenceManifestHash,
            dataEgressPolicyRef: view.dataEgressPolicyRef,
            validUntil: view.validUntil,
            assessmentVersion: view.assessmentVersion,
            purpose: view.purpose,
          };
          const old = get(
            "SELECT data_json FROM dsh_a_assessment_candidates WHERE scope_id=? AND candidate_id=?",
            [row.scope_id, candidateId],
          );
          if (old) {
            if (old.data_json !== dshAJson(candidate))
              aFail("DSH_A_ASSESSMENT_CONFLICT");
            return { ok: true, candidate, replayed: true };
          }
          authorityWrite(
            "dsh_a_assessment_candidates",
            { scope_id: row.scope_id, candidate_id: candidateId },
            { attempt_id: view.attemptId, output_hash: outputHash },
            candidate,
          );
          return { ok: true, candidate };
        });
      } finally {
        pending.delete(invocation);
        wake();
      }
    },
  };
}
