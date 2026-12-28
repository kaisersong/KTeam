import {
  buildDshDraftPreparationOwnerCommand,
} from '../../../src/runtime/multi-agent/dsh-admission-owner-command.js';
import { readKSwarmOwnedDshServiceScope, readOriginalKSwarmDshReply } from '../kswarm-service.js';
import type { KSwarmDshReplyView } from '../../../src/runtime/conversation-activity/owned-kswarm-business.js';
import {
  readOriginalDshBudgetObservation, assertOriginalDshBudgetObservationCurrent,
  assertOriginalDshBudgetObservationUnchanged, readOriginalDshDraftAdmission,
  readOriginalDshBudgetWorkSnapshot, assertOriginalDshDraftAdmissionReserved,
  assertOriginalDshDraftAdmissionUnchanged, type DshBudgetObservationView,
} from '../harness-optimization-service.js';
import { readOriginalDshAdmissionReferences } from '../main-dsh-bootstrap-authority.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import {
  dshAJson, dshAHash, dshAFields, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aApply, aFreeze, aJsonParse, aPush, aWG, aWS, aFreezeData, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';
import type { DshDraftAdmissionRequestView } from './contracts.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'source' | 'budgetBinding' | 'ownerBinding' | 'pending' | 'draftProposals'
  | 'warmCommandAuthorities' | 'currentRevision' | 'extendGuard' | 'remember'
  | 'wake' | 'pureLocal' | 'local' | 'invokeSource' | 'get' | 'requireProfile'
  | 'authorityWrite' | 'authorityBody' | 'calculateAdmission' | 'draftPreparationBasis'
  | 'persistAdmissionDecision' | 'body'
>;

export function createDraftActions({
  source, budgetBinding, ownerBinding, pending, draftProposals, warmCommandAuthorities,
  currentRevision, extendGuard, remember, wake, pureLocal, local, invokeSource, get,
  requireProfile, authorityWrite, authorityBody, calculateAdmission, draftPreparationBasis,
  persistAdmissionDecision, body,
}: Dependencies) {
  return {
    prepareDraft(frame: object, context: unknown) {
      local();
      const root = {};
      pending.add(root);
      try {
        if (!budgetBinding || !ownerBinding)
          aFail("DSH_A_OWNER_BINDING_REQUIRED");
        const refs = invokeSource(
          readOriginalDshAdmissionReferences,
          undefined,
          [source, frame, "draft_prepare"],
        ) as {
          ownerObservation?: object;
          budgetWorkSnapshot?: object;
          admissionProposal?: object;
          budgetReservation?: object;
          budgetReserveProof?: object;
        };
        if (!refs.ownerObservation || !refs.budgetWorkSnapshot)
          aFail("DSH_A_DRAFT_BASIS_REQUIRED");
        const view = invokeSource(readOriginalKSwarmDshReply, undefined, [
          ownerBinding.service,
          ownerBinding.admission,
          refs.ownerObservation,
        ]) as KSwarmDshReplyView;
        invokeSource(view.assertKnown, undefined, [], true);
        if (!refs.admissionProposal)
          invokeSource(view.assertCurrent, undefined, [], true);
        const work = invokeSource(
          readOriginalDshBudgetWorkSnapshot,
          undefined,
          [budgetBinding.port, refs.budgetWorkSnapshot],
        ) as ReturnType<typeof readOriginalDshBudgetWorkSnapshot>;
        if (
          work.state !== "observed" ||
          !work.reservation ||
          !work.head ||
          work.head.state !== "bound"
        )
          aFail("DSH_A_BUDGET_WORK_REQUIRED");
        const prior = refs.admissionProposal
          ? (aApply(aWG, draftProposals, [refs.admissionProposal]) as
              | {
                  realm: unknown;
                  data: DshARecord;
                  view: DshDraftAdmissionRequestView;
                  command: Readonly<DshARecord>;
                  scopeId: string;
                  targetDomain: string;
                  accept(commandId: string): void;
                }
              | undefined)
          : undefined;
        let fund: ReturnType<typeof readOriginalDshDraftAdmission> | undefined;
        if (refs.admissionProposal) {
          if (
            !prior ||
            prior.realm !== source ||
            !refs.budgetReservation ||
            !refs.budgetReserveProof
          )
            aFail("DSH_A_ORIGINAL_ADMISSION_PROPOSAL_REQUIRED");
          invokeSource(prior.view.assertCurrent, undefined, [], true);
          invokeSource(
            assertOriginalDshDraftAdmissionReserved,
            undefined,
            [
              budgetBinding.port,
              refs.budgetReserveProof,
              refs.budgetReservation,
            ],
            true,
          );
          fund = invokeSource(readOriginalDshDraftAdmission, undefined, [
            budgetBinding.port,
            refs.budgetReservation,
          ]) as ReturnType<typeof readOriginalDshDraftAdmission>;
        }
        let captured: ReturnType<typeof draftPreparationBasis> | undefined,
          prepared:
            | ReturnType<typeof buildDshDraftPreparationOwnerCommand>
            | undefined,
          dataCopy: DshARecord | undefined,
          acceptedId: string | undefined,
          totalChanges = 0;
        const result = body(
          frame,
          "draft_prepare",
          context,
          (data) => {
            requireProfile();
            dshAFields(data, ["commandId"]);
            if (
              typeof data.commandId !== "string" ||
              !data.commandId ||
              data.commandId.length > 256
            )
              aFail("DSH_A_COMMAND_NOT_FOUND");
            if (prior && dshAJson(prior.data) !== dshAJson(data))
              aFail("DSH_A_PROPOSAL_CONFLICT");
            const basis = draftPreparationBasis(data.commandId, view),
              r = work.reservation!,
              h = work.head!;
            if (
              typeof r.scope_json !== "string" ||
              typeof r.thread_json !== "string" ||
              typeof r.reservation_id !== "string"
            )
              aFail("DSH_A_BUDGET_WORK_CONFLICT");
            if (
              work.status.account.owner_id !== budgetBinding!.binding.ownerId ||
              work.status.account.account_id !==
                basis.baseline.mandate.budgetRef ||
              r.account_id !== basis.baseline.mandate.budgetRef ||
              r.binding_id !== basis.command.bindingId ||
              h.owner_work_id !== basis.workId ||
              dshAJson(aJsonParse(r.scope_json)) !==
                dshAJson(basis.command.scope) ||
              dshAJson(aJsonParse(r.thread_json)) !==
                dshAJson(basis.command.thread)
            )
              aFail("DSH_A_BUDGET_WORK_CONFLICT");
            const stamp = (
              (basis.command.evidence as DshARecord).manifest as DshARecord
            ).sourceSnapshotAt as string;
            const attemptId =
              "dsh-a-draft-command:" +
              dshAHash([
                "dsh-a-draft-command-v1",
                basis.scopeId,
                basis.command.bindingId,
                (basis.basis.control as DshARecord).inputSetRevision,
                basis.command.assessmentHash,
              ]);
            const command = buildDshDraftPreparationOwnerCommand({
              acceptedCommand: basis.command,
              ownerBasis: basis.basis,
              entries: basis.entries,
              sourceSnapshotAt: stamp,
              budgetReservationRef: r.reservation_id,
              attemptId,
            });
            const existing = get(
              "SELECT * FROM dsh_a_command_outbox WHERE scope_id=? AND command_id=?",
              [basis.scopeId, attemptId],
            );
            if (existing) {
              const old = authorityBody("dsh_a_command_outbox", existing);
              if (dshAJson(old.command) !== dshAJson(command.command))
                aFail("DSH_A_COMMAND_CONFLICT");
              return {
                ok: true,
                state: "reconcile",
                commandId: attemptId,
                bindingId: basis.command.bindingId,
              };
            }
            captured = basis;
            prepared = command;
            dataCopy = captureIpcData(data) as DshARecord;
            totalChanges = aNumber(
              get("SELECT total_changes() changes")!.changes,
            );
            if (!fund) return { ok: true, state: "funding_required" };
            if (
              !prior ||
              dshAJson(prior.command) !== dshAJson(command.command) ||
              fund.data.purpose !== "draft_prepare" ||
              fund.data.issuerDomain !== basis.baseline.mandate.budgetRef ||
              fund.data.operationKey !== command.command.operationKey ||
              fund.data.semanticPayloadHash !==
                command.command.semanticPayloadHash ||
              fund.data.assessmentRef !== basis.command.assessmentRef ||
              fund.data.reservationId !== r.reservation_id ||
              fund.data.mandateId !== basis.command.mandateId ||
              fund.data.mandateRevision !== basis.command.mandateRevision ||
              fund.data.authorizationEpoch !==
                basis.command.authorizationEpoch ||
              fund.reservation.initial_tokens !== r.initial_tokens ||
              fund.reservation.initial_cost !== r.initial_cost
            )
              aFail("DSH_A_BUDGET_RESERVATION_CONFLICT");
            extendGuard(() => {
              prior.view.assertLocal();
              invokeSource(
                assertOriginalDshDraftAdmissionUnchanged,
                undefined,
                [
                  budgetBinding!.port,
                  refs.budgetReserveProof,
                  refs.budgetReservation,
                ],
                true,
              );
            });
            const outbox = {
              schemaVersion: 1,
              scopeId: basis.scopeId,
              command: command.command,
              targetDomain: basis.targetDomain,
              authorityEpoch: basis.command.authorizationEpoch,
              commandClass: "generating",
              decisionId: basis.outbox.decisionId,
              selectionHash: basis.outbox.selectionHash,
              manifestLink: basis.outbox.manifestLink,
            };
            authorityWrite(
              "dsh_a_command_outbox",
              { scope_id: basis.scopeId, command_id: attemptId },
              {
                binding_id: basis.command.bindingId,
                input_id: basis.command.inputId,
                command_class: "generating",
                operation_key: command.command.operationKey,
                attempt_hash: command.command.attemptPayloadHash,
                semantic_hash: command.command.semanticPayloadHash,
                decision_id: basis.outbox.decisionId,
                target_domain: basis.targetDomain,
              },
              outbox,
            );
            const delivery = {
              schemaVersion: 1,
              scopeId: basis.scopeId,
              commandId: attemptId,
              revision: 1,
              fencingToken: 1,
              state: "pending",
            };
            authorityWrite(
              "dsh_a_delivery_heads",
              { scope_id: basis.scopeId, command_id: attemptId },
              { revision: 1, fencing_token: 1, delivery_state: "pending" },
              delivery,
            );
            acceptedId = attemptId;
            return {
              ok: true,
              state: "command_pending",
              commandId: attemptId,
              bindingId: basis.command.bindingId,
              draftCommitKey: command.draftCommitKey,
            };
          },
          fund ? true : "snapshot",
        ) as DshARecord;
        if (acceptedId) {
          prior!.accept(acceptedId);
          const current = () => prior!.view.assertCurrent();
          aPush(warmCommandAuthorities, {
            commandId: acceptedId,
            receipt: refs.budgetReservation!,
            reserveProof: refs.budgetReserveProof!,
            current,
            reserved() {
              current();
              invokeSource(
                assertOriginalDshDraftAdmissionReserved,
                undefined,
                [
                  budgetBinding!.port,
                  refs.budgetReserveProof,
                  refs.budgetReservation,
                ],
                true,
              );
            },
            local() {
              prior!.view.assertLocal();
              invokeSource(
                assertOriginalDshDraftAdmissionUnchanged,
                undefined,
                [
                  budgetBinding!.port,
                  refs.budgetReserveProof,
                  refs.budgetReservation,
                ],
                true,
              );
            },
          });
          return result;
        }
        if (result.state !== "funding_required") return result;
        const accepted = captured!,
          command = prepared!.command,
          revision = currentRevision();
        let committed: string | undefined;
        const assertLocal = () => {
          pureLocal();
          budgetBinding!.binding.assertLocal();
          if (currentRevision() !== revision) aFail("DSH_A_PROPOSAL_STALE");
        };
        const assertCurrent = () => {
          assertLocal();
          // The B snapshot was authenticated while its original call was
          // current. This accepted A preparation owns its semantic lifetime;
          // a new slot's transport guard must not re-enter the old RPC guard.
          invokeSource(view.assertKnown, undefined, [], true);
          invokeSource(readKSwarmOwnedDshServiceScope, undefined, [
            ownerBinding!.service,
            ownerBinding!.admission,
          ]);
          body(
            frame,
            "draft_prepare",
            context,
            () => {
              const now = draftPreparationBasis(
                dataCopy!.commandId as string,
                view,
              );
              if (
                !committed &&
                aNumber(get("SELECT total_changes() changes")!.changes) !==
                  totalChanges
              )
                aFail("DSH_A_PROPOSAL_STALE");
              if (
                dshAJson(now.entries) !== dshAJson(accepted.entries) ||
                now.baseline.mandate.revision !==
                  accepted.baseline.mandate.revision
              )
                aFail("DSH_A_PROPOSAL_STALE");
              return { ok: true };
            },
            "snapshot",
          );
          assertLocal();
        };
        const domain = accepted.baseline.domain,
          r = work.reservation!;
        const request = aFreezeData({
          storageScope: accepted.command.scope,
          tenantId: (accepted.command.thread as DshARecord).tenantId,
          mandateId: accepted.command.mandateId,
          mandateRevision: accepted.command.mandateRevision,
          authorizationEpoch: accepted.command.authorizationEpoch,
          budgetAuthorityHash: dshAHash([
            "dsh-a-budget-authority-v1",
            {
              storageScope: domain.storageScope,
              principalId: domain.principalId,
              authorityId: domain.authorityId,
              authorityEpoch: domain.authorityEpoch,
            },
          ]),
          accountId: r.account_id,
          bindingId: r.binding_id,
          generation: 1,
          thread: accepted.command.thread,
          initialTokens: r.initial_tokens,
          initialCostMicros: r.initial_cost,
          deadline: r.deadline,
          maxActiveWorks: accepted.baseline.mandate.limits.maxActiveWorks,
          maxDraftRequestsPerWork:
            accepted.baseline.mandate.limits.maxDraftRunsPerWork,
          command: {
            operationKey: command.operationKey,
            semanticPayloadHash: command.semanticPayloadHash,
            assessmentRef: command.assessmentRef,
            purpose: "draft_prepare",
          },
          assertCurrent,
          assertLocal,
        }) as unknown as DshDraftAdmissionRequestView;
        const proof = aFreeze(Object.create(null));
        aApply(aWS, draftProposals, [
          proof,
          {
            realm: source,
            data: dataCopy!,
            view: request,
            command,
            scopeId: accepted.scopeId,
            targetDomain: accepted.targetDomain,
            accept(id: string) {
              committed = id;
            },
          },
        ]);
        return { ok: true, state: "funding_required", proposal: proof };
      } finally {
        pending.delete(root);
        wake();
      }
    },
    finalizeAdmission(frame: object, context: unknown) {
      local();
      const root = {};
      pending.add(root);
      try {
        const refs = invokeSource(
          readOriginalDshAdmissionReferences,
          undefined,
          [source, frame, "admission_commit"],
        ) as {
          budgetObservation?: object;
          sourceScan?: object;
          ownerObservation?: object;
        };
        let budget: DshBudgetObservationView | undefined,
          budgetCurrent = false;
        if (budgetBinding && refs.budgetObservation) {
          budget = invokeSource(readOriginalDshBudgetObservation, undefined, [
            budgetBinding.port,
            refs.budgetObservation,
          ]) as DshBudgetObservationView;
          try {
            invokeSource(
              assertOriginalDshBudgetObservationCurrent,
              undefined,
              [budgetBinding.port, refs.budgetObservation],
              true,
            );
            budgetCurrent = true;
          } catch (error) {
            remember(error);
            local();
          }
        }
        return body(frame, "admission_commit", context, (data) => {
          requireProfile();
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
          if (budgetCurrent) {
            extendGuard(() => {
              invokeSource(
                assertOriginalDshBudgetObservationUnchanged,
                undefined,
                [budgetBinding!.port, refs.budgetObservation],
                true,
              );
            });
          }
          const calculation = calculateAdmission(
              data,
              refs,
              budget,
              undefined,
              true,
              budgetCurrent,
            ),
            { basis, snapshot, suggestion } = calculation;
          if (suggestion.kind === "shadow_suggestion") {
            const value = {
              schemaVersion: 1,
              scopeId: basis.domainRow.scope_id,
              inputId: snapshot.input.envelope.inputId,
              mandateId: basis.mandate.mandateId,
              mandateRevision: basis.mandate.revision,
              policyVersion: snapshot.policyVersion,
              evaluatedSnapshotHash: suggestion.evaluatedSnapshotHash,
              suggestion,
            };
            const key = {
              scope_id: value.scopeId,
              input_id: value.inputId,
              mandate_id: value.mandateId,
              policy_version: value.policyVersion,
              mandate_revision: value.mandateRevision,
              evaluated_snapshot_hash: value.evaluatedSnapshotHash,
            };
            const old = get(
              "SELECT data_json FROM dsh_a_shadow_results WHERE scope_id=? AND input_id=? AND mandate_id=? AND policy_version=? AND mandate_revision=? AND evaluated_snapshot_hash=?",
              [
                value.scopeId,
                value.inputId,
                value.mandateId,
                value.policyVersion,
                value.mandateRevision,
                value.evaluatedSnapshotHash,
              ],
            );
            if (old) {
              if (old.data_json !== dshAJson(value))
                aFail("DSH_A_DECISION_CONFLICT");
              return {
                ok: true,
                state: "shadow",
                shadow: value,
                replayed: true,
              };
            }
            authorityWrite("dsh_a_shadow_results", key, {}, value);
            return { ok: true, state: "shadow", shadow: value };
          }
          if (
            suggestion.verdict === "accept" ||
            suggestion.verdict === "followup"
          )
            aFail("DSH_A_COMMAND_AUTHORITY_REQUIRED");
          const { decision } = persistAdmissionDecision(calculation, data);
          return { ok: true, state: "review", decision };
        });
      } finally {
        pending.delete(root);
        wake();
      }
    },
  };
}
