import { readOriginalMainDshDraftSlot } from '../main-dsh-business-source.js';
import { instantMs } from '../../../src/runtime/admission/parse.js';
import {
  readOriginalMainDshBootstrapAuthority, readOriginalMainDshClock,
} from '../main-dsh-bootstrap-authority.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshSourceObjectIdentity } from '../dsh-source-object-head.js';
import {
  validateDshAStoredBody, dshAJson, dshAHash, dshAObservation, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import {
  aApply, aOwn, aFreeze, aArray, aJsonParse, aPush, aInteger, aWG, aFreezeData, aFail,
} from './intrinsics.js';
import type { AdmissionServices } from './services.js';
import type {
  DshClaimedCommandView, DshAssessmentRequestView, DshDraftSourceBodyView,
} from './contracts.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'budgetBinding' | 'ownerBinding' | 'pending' | 'commandClaims'
  | 'warmCommandAuthorities' | 'currentRevision' | 'wake' | 'pureLocal' | 'local'
  | 'invokeSource' | 'get' | 'all' | 'requireProfile' | 'readData' | 'authorityBody'
  | 'currentAdmissionBaseline' | 'sourceBodies' | 'assertPhysicalComposition' | 'body'
>;

export function createAssessmentViews({
  owner, source, budgetBinding, ownerBinding, pending, commandClaims, warmCommandAuthorities,
  currentRevision, wake, pureLocal, local, invokeSource, get, all, requireProfile, readData,
  authorityBody, currentAdmissionBaseline, sourceBodies, assertPhysicalComposition, body,
}: Dependencies) {
  return {
    assertAssessmentExecution(realm: unknown, attemptId: string) {
      const request = this.readAssessmentRequest(realm, attemptId);
      body(
        { attemptId },
        "read_assessment",
        { requestSource: "scheduler", bootstrapAuthority: realm },
        () => {
          request.assertLocal();
          const domain = get(
            "SELECT state FROM dsh_a_domains WHERE profile_id=? AND workspace_id=?",
            [request.storageScope.profileId, request.storageScope.workspaceId],
          );
          if (!domain || domain.state !== "active")
            aFail("DSH_A_AUTHORITY_UNCONFIRMED");
          const document = request.mandate;
          if (
            document.status !== "active" ||
            document.revision !== request.mandateRevision ||
            document.authorizationEpoch !== request.authorizationEpoch
          )
            aFail("DSH_A_MANDATE_UNCONFIRMED");
          if (!budgetBinding) aFail("DSH_A_BUDGET_BINDING_REQUIRED");
          const baseline = currentAdmissionBaseline(
            ((request.input.envelope as DshARecord).thread as DshARecord)
              .sourceBindingId as string,
            request.mandateId,
          );
          if (
            baseline.mandate.revision !== request.mandateRevision ||
            baseline.mandate.authorizationEpoch !== request.authorizationEpoch
          )
            aFail("DSH_A_MANDATE_UNCONFIRMED");
          if (
            baseline.egress.enabled !== true ||
            baseline.egress.policyRef !== request.dataEgressPolicyRef
          )
            aFail("DSH_A_EGRESS_REQUIRED");
          let model = false,
            admission = false;
          for (
            let i = 0;
            i < (baseline.egress.modelIds as string[]).length;
            i++
          )
            if ((baseline.egress.modelIds as string[])[i] === request.modelId)
              model = true;
          for (
            let i = 0;
            i < (baseline.egress.purposes as string[]).length;
            i++
          )
            if ((baseline.egress.purposes as string[])[i] === request.purpose)
              admission = true;
          if (!model || !admission) aFail("DSH_A_EGRESS_REQUIRED");
          const clock = invokeSource(readOriginalMainDshClock, undefined, [
            realm,
            owner,
            source,
          ]) as ReturnType<typeof readOriginalMainDshClock>;
          if (
            clock.projection.state !== "verified" ||
            clock.projection.nowMs >= request.validUntil ||
            clock.projection.nowMs >= request.deadline
          )
            aFail("DSH_A_TIME_UNCONFIRMED");
          const envelope = request.input.envelope as DshARecord,
            proof = request.proof as DshARecord,
            actor = proof.actorEvidence as DshARecord;
          if (
            (envelope.kind !== "created" && envelope.kind !== "edited") ||
            actor.kind === "unknown" ||
            typeof actor.triggerActorId !== "string" ||
            dshAJson(proof.authScope) !==
              dshAJson((baseline.configuration.binding as DshARecord).authScope)
          )
            aFail("DSH_A_SOURCE_PROOF_UNCONFIRMED");
          let allowedActor = false,
            readAction = false,
            modelAction = false;
          for (
            let i = 0;
            i < baseline.mandate.allowedActorProviderIds.length;
            i++
          )
            if (
              baseline.mandate.allowedActorProviderIds[i] ===
              actor.triggerActorId
            )
              allowedActor = true;
          for (let i = 0; i < baseline.mandate.allowedActions.length; i++) {
            if (baseline.mandate.allowedActions[i] === "source.read")
              readAction = true;
            if (baseline.mandate.allowedActions[i] === "model.process_source")
              modelAction = true;
          }
          if (!allowedActor || !readAction || !modelAction)
            aFail("DSH_A_MANDATE_ACTION_UNAVAILABLE");
          const storedWindow = get(
            "SELECT * FROM dsh_a_windows WHERE scope_id=? AND source_binding_id=? AND prefix_mode_hash=?",
            [
              baseline.domainRow.scope_id,
              baseline.mandate.sourceBindingId,
              baseline.prefixModeHash,
            ],
          );
          if (!storedWindow) aFail("DSH_A_WINDOW_UNCONFIRMED");
          const acceptedWindow = authorityBody("dsh_a_windows", storedWindow),
            window = acceptedWindow.window as DshARecord;
          if (
            acceptedWindow.clockDomain !== clock.projection.domainId ||
            acceptedWindow.clockEpoch !== clock.projection.qualificationEpoch ||
            acceptedWindow.configurationRevision !==
              baseline.configurationRow.revision ||
            acceptedWindow.mandateRevision !== baseline.mandate.revision ||
            !envelope.providerOccurredAt ||
            !envelope.providerTimeEvidenceRef ||
            instantMs(envelope.providerOccurredAt as string) <=
              instantMs(window.effectiveAt as string) ||
            instantMs(envelope.providerOccurredAt as string) >
              clock.projection.nowMs
          )
            aFail("DSH_A_FRESHNESS_UNCONFIRMED");
          assertPhysicalComposition(realm, budgetBinding);
          invokeSource(clock.assertLocal, undefined, [], true);
          request.assertLocal();
          return { ok: true };
        },
        "snapshot",
      );
    },
    readDraftBody(
      realm: unknown,
      claim: object,
      slotDelivery: object,
    ): DshDraftSourceBodyView {
      const member = aApply(aWG, commandClaims, [claim]) as
        | { realm: unknown; view: DshClaimedCommandView }
        | undefined;
      if (
        !member ||
        member.realm !== realm ||
        member.view.operation !== "prepare_dsh_slot" ||
        member.view.command.action !== "prepare_draft"
      )
        aFail("DSH_A_ORIGINAL_DRAFT_CLAIM_REQUIRED");
      local();
      const root = {};
      pending.add(root);
      try {
        if (!budgetBinding || !ownerBinding)
          aFail("DSH_A_OWNER_BINDING_REQUIRED");
        const original = invokeSource(readOriginalMainDshDraftSlot, undefined, [
          slotDelivery,
          realm,
          owner,
          claim,
        ]) as ReturnType<typeof readOriginalMainDshDraftSlot>;
        if (
          original.runtime !== budgetBinding.runtime ||
          original.budgetSource !== budgetBinding.source ||
          dshAJson(original.command) !== dshAJson(member.view.command)
        )
          aFail("DSH_A_DRAFT_SLOT_CONFLICT");
        invokeSource(original.assertKnown, undefined, [], true);
        let warm: (typeof warmCommandAuthorities)[number] | undefined;
        for (let i = 0; i < warmCommandAuthorities.length; i++)
          if (warmCommandAuthorities[i]!.commandId === member.view.commandId)
            warm = warmCommandAuthorities[i];
        if (!warm || !member.view.budgetReservation)
          aFail("DSH_A_ORIGINAL_DRAFT_CLAIM_REQUIRED");
        const command = member.view.command,
          revision = currentRevision();
        let nativeLocal: (() => void) | undefined;
        const read = () => {
          // Semantic current deliberately excludes the consumed command budget
          // proof and the already leased delivery CAS.
          warm!.current();
          return body(
            { commandId: command.commandId },
            "read_draft_body",
            { requestSource: "scheduler", bootstrapAuthority: realm },
            () => {
              requireProfile();
              invokeSource(original.assertKnown, undefined, [], true);
              const native = invokeSource(
                readOriginalMainDshBootstrapAuthority,
                undefined,
                [realm, owner, source],
              ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
              nativeLocal = native.assertLocal;
              const row = get(
                "SELECT * FROM dsh_a_command_outbox WHERE command_id=?",
                [command.commandId],
              );
              if (
                !row ||
                dshAJson(authorityBody("dsh_a_command_outbox", row).command) !==
                  dshAJson(command)
              )
                aFail("DSH_A_COMMAND_CONFLICT");
              const sourceBindingId = (command.thread as DshARecord)
                  .sourceBindingId,
                mandateId = command.mandateId;
              if (
                typeof sourceBindingId !== "string" ||
                typeof mandateId !== "string"
              )
                aFail("DSH_A_SCOPE_CONFLICT");
              const baseline = currentAdmissionBaseline(
                sourceBindingId,
                mandateId,
              );
              if (
                baseline.domain.state !== "active" ||
                baseline.mandate.revision !== command.mandateRevision ||
                baseline.mandate.authorizationEpoch !==
                  command.authorizationEpoch
              )
                aFail("DSH_A_WORK_AUTHORITY_CHANGED");
              const registered = get(
                "SELECT * FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",
                [row.scope_id, row.target_domain],
              );
              if (!registered) aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
              const registration = authorityBody(
                "dsh_a_owner_domains",
                registered,
              );
              const output = captureIpcData(
                  original.observation.output,
                ) as DshARecord,
                slot = output.slot as DshARecord,
                manifest = output.inputManifest as DshARecord;
              if (
                output.ok !== true ||
                original.observation.operation !== "read_dsh_slot" ||
                !slot ||
                !manifest ||
                slot.kind !== "dsh_draft_slot" ||
                slot.writerStoreId !== registration.storeId ||
                slot.projectId !== command.targetWorkId ||
                slot.inputSetRevision !== command.inputSetRevision ||
                slot.assessmentHash !== command.assessmentHash ||
                slot.executionProfile !== command.executionProfile ||
                slot.state !== "prepared"
              )
                aFail("DSH_A_DRAFT_SLOT_CONFLICT");
              const slotPlain = captureIpcData(slot) as DshARecord;
              delete slotPlain.recordDigest;
              if (
                slot.recordDigest !== dshAHash(["dsh-record-v1", slotPlain]) ||
                dshAJson(slot.scope) !== dshAJson(command.scope)
              )
                aFail("DSH_A_DRAFT_SLOT_CONFLICT");
              const acceptedSlotRow = get(
                "SELECT * FROM dsh_a_owner_receipts WHERE scope_id=? AND command_id=?",
                [row.scope_id, command.commandId],
              );
              if (!acceptedSlotRow) aFail("DSH_A_OWNER_RECEIPT_REQUIRED");
              const acceptedSlot = authorityBody(
                  "dsh_a_owner_receipts",
                  acceptedSlotRow,
                ),
                slotReceipt = acceptedSlot.receipt as DshARecord;
              if (
                slotReceipt.result !== "applied" ||
                slotReceipt.slotId !== slot.id ||
                slotReceipt.operationKey !== command.operationKey ||
                !aInteger(slotReceipt.ownerVersion)
              )
                aFail("DSH_A_DRAFT_SLOT_CONFLICT");
              const core = captureIpcData(manifest) as DshARecord;
              delete core.manifestHash;
              if (
                manifest.manifestHash !==
                  dshAHash(["dsh-input-manifest-v1", core]) ||
                manifest.bindingId !== command.bindingId ||
                manifest.inputSetRevision !== command.inputSetRevision ||
                manifest.triggerAssessmentHash !== command.assessmentHash
              )
                aFail("DSH_A_DRAFT_MANIFEST_CONFLICT");
              const entries = manifest.entries as DshARecord[],
                expected = (
                  (command.evidence as DshARecord).manifest as DshARecord
                ).entries as DshARecord[];
              if (!aArray(entries) || entries.length !== expected.length)
                aFail("DSH_A_DRAFT_MANIFEST_CONFLICT");
              for (let i = 0; i < entries.length; i++) {
                const entry = entries[i]!,
                  copy = captureIpcData(entry) as DshARecord;
                delete copy.admissionEvidenceManifestHash;
                if (dshAJson(copy) !== dshAJson(expected[i]))
                  aFail("DSH_A_DRAFT_MANIFEST_CONFLICT");
                const consumed = all(
                  "SELECT o.* FROM dsh_a_command_outbox o JOIN dsh_a_owner_receipts r ON r.scope_id=o.scope_id AND r.command_id=o.command_id WHERE o.scope_id=? AND o.binding_id=? AND o.input_id=?",
                  [row.scope_id, command.bindingId, entry.inputId],
                );
                let matched = false;
                for (let j = 0; j < consumed.length; j++) {
                  const accepted = authorityBody(
                    "dsh_a_command_outbox",
                    consumed[j]!,
                  ).command as DshARecord;
                  if (
                    (accepted.action === "create_draft_work" ||
                      accepted.action === "append_input") &&
                    accepted.evidenceManifestHash ===
                      entry.admissionEvidenceManifestHash
                  )
                    matched = true;
                }
                if (!matched) aFail("DSH_A_INPUT_NOT_CONSUMED");
              }
              const bodies = sourceBodies(manifest),
                policy = baseline.egress;
              let draftAllowed = false;
              for (let i = 0; i < (policy.purposes as string[]).length; i++)
                if ((policy.purposes as string[])[i] === "draft")
                  draftAllowed = true;
              if (!draftAllowed || policy.enabled !== true)
                aFail("DSH_A_EGRESS_REQUIRED");
              assertPhysicalComposition(realm, budgetBinding!);
              return {
                command,
                slot,
                inputManifest: manifest,
                bodies,
                storageScope: command.scope,
                tenantId: (command.thread as DshARecord).tenantId,
                mandateId: command.mandateId,
                mandateRevision: command.mandateRevision,
                authorizationEpoch: command.authorizationEpoch,
                budgetAuthorityHash: dshAHash([
                  "dsh-a-budget-authority-v1",
                  {
                    storageScope: baseline.domain.storageScope,
                    principalId: baseline.domain.principalId,
                    authorityId: baseline.domain.authorityId,
                    authorityEpoch: baseline.domain.authorityEpoch,
                  },
                ]),
                accountId: baseline.mandate.budgetRef,
                ownerVersion: slotReceipt.ownerVersion,
                modelId: (policy.modelIds as string[])[0],
                provider: policy.provider,
                destinationRef: policy.destinationRef,
                dataEgressPolicyRef: policy.policyRef,
                validUntil: instantMs(policy.validUntil as string),
                deadline: instantMs(command.executionDeadline as string),
              };
            },
            "snapshot",
          ) as Omit<
            DshDraftSourceBodyView,
            "budgetReservation" | "assertCurrent" | "assertLocal"
          >;
        };
        const snapshot = aFreezeData(read());
        const assertLocal = () => {
          pureLocal();
          nativeLocal?.();
          budgetBinding!.binding.assertLocal();
          original.assertKnown();
          if (currentRevision() !== revision)
            aFail("DSH_A_DRAFT_AUTHORITY_STALE");
        };
        const assertCurrent = () => {
          assertLocal();
          if (dshAJson(read()) !== dshAJson(snapshot))
            aFail("DSH_A_DRAFT_AUTHORITY_STALE");
          assertLocal();
        };
        return aFreeze({
          ...snapshot,
          budgetReservation: member.view.budgetReservation,
          assertCurrent,
          assertLocal,
        });
      } finally {
        pending.delete(root);
        wake();
      }
    },
    readAssessmentBody(realm: unknown, attemptId: string) {
      this.assertAssessmentExecution(realm, attemptId);
      const request = this.readAssessmentRequest(realm, attemptId);
      return body(
        { attemptId },
        "read_assessment",
        { requestSource: "scheduler", bootstrapAuthority: realm },
        () => {
          request.assertLocal();
          const rows = sourceBodies(request.evidenceManifest as DshARecord);
          request.assertLocal();
          return rows;
        },
        "snapshot",
      ) as readonly Readonly<{
        inputId: string;
        snapshotRef: string;
        objectKind: string;
        objectId: string;
        providerRevision: string;
        contentHash: string;
        title: string | null;
        body: string | null;
      }>[];
    },
    readAssessmentRequest(
      realm: unknown,
      attemptId: string,
    ): DshAssessmentRequestView {
      let assessmentLocal: (() => void) | undefined;
      let snapshot: DshARecord;
      const read = () =>
        body(
          { attemptId },
          "read_assessment",
          { requestSource: "scheduler", bootstrapAuthority: realm },
          () => {
            const qualification = invokeSource(
              readOriginalMainDshBootstrapAuthority,
              undefined,
              [realm, owner, source],
            ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
            assessmentLocal = qualification.assertLocal;
            requireProfile();
            if (
              typeof attemptId !== "string" ||
              !attemptId ||
              attemptId.length > 256
            )
              aFail("DSH_A_ASSESSMENT_NOT_FOUND");
            const row = get(
              "SELECT * FROM dsh_a_assessment_attempts WHERE attempt_id=?",
              [attemptId],
            );
            if (!row) aFail("DSH_A_ASSESSMENT_NOT_FOUND");
            const attempt = authorityBody("dsh_a_assessment_attempts", row);
            if (
              row.body_hash !==
                dshAHash([
                  "dsh-a-authority-row-v1",
                  "dsh_a_assessment_attempts",
                  attempt,
                ]) ||
              attempt.attemptId !== attemptId
            )
              aFail("DSH_A_ASSESSMENT_CONFLICT");
            const domainRow = get(
              "SELECT * FROM dsh_a_domains WHERE scope_id=?",
              [row.scope_id],
            );
            if (!domainRow) aFail("DSH_A_DOMAIN_REQUIRED");
            const domain = captureIpcData(
              aJsonParse(domainRow.data_json as string),
            ) as DshARecord;
            const mandateRow = get(
              "SELECT * FROM dsh_a_mandates WHERE scope_id=? AND mandate_id=? AND mandate_revision=?",
              [row.scope_id, row.mandate_id, row.mandate_revision],
            );
            if (!mandateRow) aFail("DSH_A_MANDATE_REQUIRED");
            const storedMandate = authorityBody("dsh_a_mandates", mandateRow);
            const mandate = (storedMandate.projection as DshARecord)
              .document as DshARecord;
            const input = readData(
              "dsh_a_inbox",
              "input_id",
              row.input_id as string,
            );
            if (!input) aFail("DSH_A_INPUT_NOT_FOUND");
            const proofRow = get(
              "SELECT proof_hash,data_json FROM dsh_a_input_proofs WHERE input_id=? AND proof_version=?",
              [row.input_id, row.proof_version],
            );
            if (!proofRow) aFail("DSH_A_PROOF_NOT_FOUND");
            const proof = captureIpcData(
              aJsonParse(proofRow.data_json as string),
            ) as DshARecord;
            validateDshAStoredBody("dsh_a_input_proofs", proof);
            if (proofRow.proof_hash !== dshAHash(proof))
              aFail("DSH_A_PROOF_CONFLICT");
            const envelope = input.envelope as DshARecord,
              objectHead = readData(
                "dsh_a_object_heads",
                "object_id",
                dshSourceObjectIdentity(dshAObservation(envelope)),
              );
            if (!objectHead || (objectHead.state as DshARecord).freeze !== null)
              aFail("DSH_A_INPUT_NOT_CURRENT");
            const current = (objectHead.state as DshARecord)
              .current as DshARecord;
            if (
              !current ||
              current.providerRevision !== envelope.providerRevision ||
              current.contentHash !== envelope.contentHash
            )
              aFail("DSH_A_INPUT_NOT_CURRENT");
            const refs: string[] = [];
            if (Array.isArray(attempt.sourceSnapshotRefs))
              for (let i = 0; i < attempt.sourceSnapshotRefs.length; i++) {
                if (typeof attempt.sourceSnapshotRefs[i] !== "string")
                  aFail("DSH_A_ASSESSMENT_CONFLICT");
                aPush(refs, attempt.sourceSnapshotRefs[i]);
              }
            else aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
            if (!attempt.modelPolicy || !attempt.evidenceManifest)
              aFail("DSH_A_ASSESSMENT_CONFLICT");
            const policy = attempt.modelPolicy as DshARecord,
              manifest = attempt.evidenceManifest as DshARecord;
            for (const key of [
              "operationKey",
              "semanticPayloadHash",
              "maxAttempts",
              "deadline",
              "validUntil",
              "purpose",
              "evidenceRefs",
            ])
              if (!aOwn(attempt, key)) aFail("DSH_A_ASSESSMENT_CONFLICT");
            return {
              schemaVersion: 1,
              kind: "dsh_assessment_request_v1",
              attemptId,
              tenantId: (envelope.authScope as DshARecord).tenantId,
              mandateId: mandate.mandateId,
              mandateRevision: mandate.revision,
              authorizationEpoch: mandate.authorizationEpoch,
              inputId: row.input_id,
              evidenceManifestHash: manifest.manifestHash,
              modelId: policy.modelId,
              promptVersion: policy.promptVersion,
              ruleVersion: policy.ruleVersion,
              dataEgressPolicyRef: mandate.dataEgressPolicyRef,
              validUntil: attempt.validUntil,
              assessmentVersion: row.assessment_version,
              purpose: attempt.purpose,
              operationKey: attempt.operationKey,
              semanticPayloadHash: attempt.semanticPayloadHash,
              maxAttempts: attempt.maxAttempts,
              deadline: attempt.deadline,
              evidenceRefs: attempt.evidenceRefs,
              storageScope: domain.storageScope,
              principalId: domain.principalId,
              authorityId: domain.authorityId,
              authorityEpoch: domain.authorityEpoch,
              budgetAuthorityHash: dshAHash([
                "dsh-a-budget-authority-v1",
                {
                  storageScope: domain.storageScope,
                  principalId: domain.principalId,
                  authorityId: domain.authorityId,
                  authorityEpoch: domain.authorityEpoch,
                },
              ]),
              accountId: mandate.budgetRef,
              mandate,
              attempt,
              input,
              proof,
              evidenceManifest: attempt.evidenceManifest,
              model: {
                ...(attempt.modelPolicy as DshARecord),
                dataEgressPolicyRef: mandate.dataEgressPolicyRef,
              },
              sourceSnapshotRefs: refs,
            };
          },
          "snapshot",
        ) as DshARecord;
      snapshot = aFreezeData(read());
      const version = currentRevision();
      const assertLocal = () => {
        pureLocal();
        if (assessmentLocal) invokeSource(assessmentLocal, undefined, [], true);
        if (currentRevision() !== version) aFail("DSH_A_ASSESSMENT_STALE");
      };
      const assertCurrent = () => {
        assertLocal();
        if (dshAJson(read()) !== dshAJson(snapshot))
          aFail("DSH_A_ASSESSMENT_STALE");
        assertLocal();
      };
      return aFreeze({
        ...snapshot,
        assertCurrent,
        assertLocal,
      }) as unknown as DshAssessmentRequestView;
    },
  };
}
