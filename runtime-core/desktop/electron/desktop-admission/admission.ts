import { instantMs } from '../../../src/runtime/admission/parse.js';
import {
  readOriginalDshBudgetObservation, assertOriginalDshBudgetObservationCurrent,
  assertOriginalDshBudgetObservationUnchanged, readOriginalDshDraftAdmission,
  assertOriginalDshDraftAdmissionReserved, assertOriginalDshDraftAdmissionUnchanged,
  type DshBudgetObservationView,
} from '../harness-optimization-service.js';
import {
  readOriginalMainDshBootstrapAuthority, readOriginalDshAdmissionReferences,
  readOriginalMainDshClock,
} from '../main-dsh-bootstrap-authority.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshSourceObjectIdentity } from '../dsh-source-object-head.js';
import {
  dshAJson, dshAHash, dshAFields, dshAObservation, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import {
  aNumber, aApply, aFreeze, aPush, aInteger, aMinimum, aWG, aWS, aFreezeData, aFail,
} from './intrinsics.js';
import type { AdmissionServices } from './services.js';
import type { DshDraftAdmissionRequestView } from './contracts.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'budgetBinding' | 'pending' | 'admissionProposals'
  | 'warmCommandAuthorities' | 'currentRevision' | 'extendGuard' | 'wake'
  | 'pureLocal' | 'local' | 'invokeSource' | 'get' | 'requireProfile' | 'readData'
  | 'authorityWrite' | 'authorityBody' | 'currentAdmissionBaseline' | 'calculateAdmission'
  | 'admissionCommand' | 'persistAdmissionDecision' | 'body'
>;

export function createAdmissionActions({
  owner, source, budgetBinding, pending, admissionProposals, warmCommandAuthorities,
  currentRevision, extendGuard, wake, pureLocal, local, invokeSource, get, requireProfile,
  readData, authorityWrite, authorityBody, currentAdmissionBaseline, calculateAdmission,
  admissionCommand, persistAdmissionDecision, body,
}: Dependencies) {
  return {
    commitAdmission(frame: object, context: unknown) {
      local();
      const root = {};
      pending.add(root);
      try {
        if (!budgetBinding) aFail("DSH_A_BUDGET_BINDING_REQUIRED");
        const refs = invokeSource(
          readOriginalDshAdmissionReferences,
          undefined,
          [source, frame, "admission_commit"],
        ) as {
          admissionProposal?: object;
          budgetReservation?: object;
          budgetReserveProof?: object;
          sourceScan?: object;
          ownerObservation?: object;
        };
        const proposal = refs.admissionProposal
          ? (aApply(aWG, admissionProposals, [refs.admissionProposal]) as
              | {
                  realm: unknown;
                  data: DshARecord;
                  calculation: ReturnType<typeof calculateAdmission>;
                  view: DshDraftAdmissionRequestView;
                  accept(commandId: string): void;
                }
              | undefined)
          : undefined;
        if (!proposal || proposal.realm !== source)
          aFail("DSH_A_ORIGINAL_ADMISSION_PROPOSAL_REQUIRED");
        if (!refs.budgetReservation || !refs.budgetReserveProof)
          aFail("DSH_A_BUDGET_RESERVATION_REQUIRED");
        invokeSource(
          assertOriginalDshDraftAdmissionReserved,
          undefined,
          [budgetBinding.port, refs.budgetReserveProof, refs.budgetReservation],
          true,
        );
        const fund = invokeSource(readOriginalDshDraftAdmission, undefined, [
          budgetBinding.port,
          refs.budgetReservation,
        ]) as ReturnType<typeof readOriginalDshDraftAdmission>;
        let acceptedCommandId: string | undefined;
        const result = body(frame, "admission_commit", context, (data) => {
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
          if (dshAJson(data) !== dshAJson(proposal.data))
            aFail("DSH_A_PROPOSAL_CONFLICT");
          extendGuard(() => {
            invokeSource(proposal.view.assertLocal, undefined, [], true);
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
          const budget: DshBudgetObservationView = {
            schemaVersion: 1,
            kind: "ledger_observation",
            ownerId: fund.ownerId,
            ownerEpoch: fund.ownerEpoch,
            profileId: fund.data.scope.profileId,
            workspaceId: fund.data.scope.workspaceId,
            status: fund.status,
          };
          const calculation = calculateAdmission(
              data as DshARecord,
              refs,
              budget,
              fund,
            ),
            { snapshot, suggestion, basis, assessment, candidate, attempt } =
              calculation;
          if (suggestion.kind === "shadow_suggestion")
            return { ok: true, state: "shadow", suggestion };
          if (!assessment || !candidate || !attempt)
            aFail("DSH_A_ASSESSMENT_REQUIRED");
          const positive =
            suggestion.verdict === "accept" ||
            suggestion.verdict === "followup";
          const command = positive
            ? admissionCommand(calculation, fund.data.reservationId)
            : null;
          if (
            command &&
            (fund.data.issuerDomain !== basis.mandate.budgetRef ||
              fund.data.mandateId !== basis.mandate.mandateId ||
              fund.data.mandateRevision !== basis.mandate.revision ||
              fund.data.authorizationEpoch !==
                basis.mandate.authorizationEpoch ||
              dshAJson(fund.data.scope) !== dshAJson(basis.scope) ||
              dshAJson(fund.data.thread) !==
                dshAJson(snapshot.input.envelope.thread) ||
              fund.data.operationKey !== command.command.operationKey ||
              fund.data.semanticPayloadHash !==
                command.command.semanticPayloadHash ||
              fund.data.assessmentRef !== assessment.assessmentId ||
              fund.data.purpose !== "draft_admission" ||
              fund.data.state !== "reserved" ||
              fund.reservation.initial_tokens !== proposal.view.initialTokens ||
              fund.reservation.initial_cost !== proposal.view.initialCostMicros)
          )
            aFail("DSH_A_BUDGET_RESERVATION_CONFLICT");
          const {
            scopeId,
            inputId,
            mandateId,
            decisionId,
            decision,
            selected,
          } = persistAdmissionDecision(calculation, data);
          if (!command) return { ok: true, state: "review", decision };
          if (!calculation.workRow) {
            const binding = {
              bindingId: command.bindingId,
              mandateId,
              thread: snapshot.input.envelope.thread,
              generation: 1,
              ownerKind: "kswarm_dsh",
              version: 1,
              transport: {
                kind: "reserved",
                createOperationKey: command.command.operationKey,
                createCommandId: command.command.commandId,
                canonicalInitialInputId: inputId,
                canonicalCreateManifestHash: command.ownerManifest.manifestHash,
              },
            };
            authorityWrite(
              "dsh_a_work_bindings",
              { scope_id: scopeId, binding_id: command.bindingId },
              {
                source_binding_id: data.bindingId,
                stable_thread_key: dshAHash(snapshot.input.envelope.thread),
                generation: 1,
                mandate_id: mandateId,
                revision: 1,
                transport_kind: "reserved",
                create_command_id: command.command.commandId,
                canonical_initial_input_id: inputId,
                canonical_manifest_hash: command.ownerManifest.manifestHash,
              },
              binding,
            );
          }
          const outbox = {
            schemaVersion: 1,
            scopeId,
            command: command.command,
            targetDomain: command.ownerDomain,
            authorityEpoch: basis.mandate.authorizationEpoch,
            commandClass: "generating",
            decisionId,
            selectionHash: dshAHash(selected),
            manifestLink: command.manifestLink,
          };
          const previousCommand = get(
            "SELECT * FROM dsh_a_command_outbox WHERE scope_id=? AND command_id=?",
            [scopeId, command.command.commandId],
          );
          if (previousCommand) {
            if (previousCommand.data_json !== dshAJson(outbox))
              aFail("DSH_A_COMMAND_CONFLICT");
          } else {
            authorityWrite(
              "dsh_a_command_outbox",
              { scope_id: scopeId, command_id: command.command.commandId },
              {
                binding_id: command.bindingId,
                input_id: inputId,
                command_class: "generating",
                operation_key: command.command.operationKey,
                attempt_hash: command.command.attemptPayloadHash,
                semantic_hash: command.command.semanticPayloadHash,
                decision_id: decisionId,
                target_domain: command.ownerDomain,
              },
              outbox,
            );
            const delivery = {
              schemaVersion: 1,
              scopeId,
              commandId: command.command.commandId,
              revision: 1,
              fencingToken: 1,
              state: "pending",
            };
            authorityWrite(
              "dsh_a_delivery_heads",
              { scope_id: scopeId, command_id: command.command.commandId },
              { revision: 1, fencing_token: 1, delivery_state: "pending" },
              delivery,
            );
          }
          acceptedCommandId = command.command.commandId as string;
          return {
            ok: true,
            state: "command_pending",
            decision,
            commandId: acceptedCommandId,
            bindingId: command.bindingId,
          };
        });
        if (acceptedCommandId) {
          proposal.accept(acceptedCommandId);
          const current = () => {
            proposal.view.assertCurrent();
          };
          const reserved = () => {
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
          };
          const local = () => {
            proposal.view.assertLocal();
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
          };
          aPush(warmCommandAuthorities, {
            commandId: acceptedCommandId,
            receipt: refs.budgetReservation,
            reserveProof: refs.budgetReserveProof,
            current,
            reserved,
            local,
          });
        }
        return result;
      } finally {
        pending.delete(root);
        wake();
      }
    },
    prepareAdmission(frame: object, context: unknown) {
      local();
      const root = {};
      pending.add(root);
      try {
        if (!budgetBinding) aFail("DSH_A_BUDGET_BINDING_REQUIRED");
        const refs = invokeSource(
          readOriginalDshAdmissionReferences,
          undefined,
          [source, frame, "admission_commit"],
        ) as {
          budgetObservation?: object;
          sourceScan?: object;
          ownerObservation?: object;
        };
        if (!refs.budgetObservation) aFail("DSH_A_BUDGET_OBSERVATION_REQUIRED");
        // Full Source/current is outside the A transaction: its original budget
        // Source re-reads A. The transaction below keeps the account pure cut.
        invokeSource(
          assertOriginalDshBudgetObservationCurrent,
          undefined,
          [budgetBinding.port, refs.budgetObservation],
          true,
        );
        const observed = invokeSource(
          readOriginalDshBudgetObservation,
          undefined,
          [budgetBinding.port, refs.budgetObservation],
        ) as DshBudgetObservationView;
        let calculation: ReturnType<typeof calculateAdmission> | undefined,
          dataCopy: DshARecord | undefined,
          command: ReturnType<typeof admissionCommand> | undefined,
          totalChanges = 0;
        const result = body(frame, "admission_commit", context, (data) => {
          requireProfile();
          dataCopy = data as DshARecord;
          extendGuard(() => {
            invokeSource(
              assertOriginalDshBudgetObservationUnchanged,
              undefined,
              [budgetBinding!.port, refs.budgetObservation],
              true,
            );
          });
          calculation = calculateAdmission(dataCopy, refs, observed);
          const { snapshot, suggestion, assessment } = calculation;
          if (suggestion.kind === "shadow_suggestion")
            return { ok: true, state: "shadow", suggestion };
          if (
            !assessment ||
            !(
              suggestion.verdict === "accept" ||
              suggestion.verdict === "followup" ||
              (suggestion.verdict === "needs_review" &&
                suggestion.reasonCodes.length === 1 &&
                suggestion.reasonCodes[0] === "BUDGET_UNCONFIRMED")
            )
          )
            return { ok: true, state: "review", suggestion };
          // A proposal is intentionally not a positive decision. The remaining
          // slot/headroom is unknown until the original fund allocates it.
          if (
            assessment.uncertainty !== null ||
            assessment.purpose !== "admission" ||
            snapshot.clock.state !== "verified" ||
            instantMs(assessment.validUntil) <= snapshot.clock.nowMs ||
            snapshot.freshness.state !== "known" ||
            snapshot.freshness.value.state !== "fresh" ||
            snapshot.egress.state !== "known" ||
            snapshot.egress.value.decision !== "allow"
          )
            aFail("DSH_A_PROPOSAL_UNQUALIFIED");
          let draftEgress = false;
          for (let i = 0; i < snapshot.egress.value.purposes.length; i++)
            if (snapshot.egress.value.purposes[i] === "draft")
              draftEgress = true;
          if (!draftEgress) aFail("DSH_A_EGRESS_REQUIRED");
          if (
            snapshot.binding.state !== "known" ||
            snapshot.binding.value.kind === "reserved"
          )
            aFail("DSH_A_BINDING_PENDING");
          const bound =
            snapshot.binding.value.kind === "bound"
              ? snapshot.binding.value
              : null;
          if (
            bound &&
            (bound.stopped ||
              bound.terminal ||
              bound.completionReached ||
              bound.generationClosed ||
              bound.workGuard.mode !== "auto_draft")
          )
            aFail("DSH_A_OWNER_NOT_RESUMABLE");
          if (
            bound
              ? assessment.suggestedIntent !== "followup" &&
                assessment.suggestedIntent !== "draft_request"
              : assessment.suggestedIntent !== "draft_request"
          )
            aFail("DSH_A_PROPOSAL_UNQUALIFIED");
          command = admissionCommand(calculation, "dsh-unfunded-proposal");
          const existing = get(
            "SELECT command_id FROM dsh_a_command_outbox WHERE scope_id=? AND operation_key=?",
            [
              calculation.basis.domainRow.scope_id,
              command.command.operationKey,
            ],
          );
          if (existing)
            return {
              ok: true,
              state: "reconcile",
              commandId: existing.command_id,
            };
          totalChanges = aNumber(
            get("SELECT total_changes() AS changes")!.changes,
          );
          return { ok: true, state: "funding_required", suggestion };
        }) as DshARecord;
        if (result.state !== "funding_required") return result;
        const accepted = calculation!,
          acceptedData = aFreezeData(captureIpcData(dataCopy) as DshARecord),
          version = currentRevision();
        let acceptedCommandId: string | undefined;
        let currentClock = accepted.clock;
        const native = invokeSource(
          readOriginalMainDshBootstrapAuthority,
          undefined,
          [source, owner, source],
        ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
        const localBase = () => {
          pureLocal();
          invokeSource(native.assertLocal, undefined, [], true);
          invokeSource(accepted.scanView!.assertCurrent, undefined, [], true);
          if (currentRevision() !== version) aFail("DSH_A_PROPOSAL_STALE");
        };
        const assertLocal = () => {
          localBase();
          invokeSource(currentClock.assertLocal, undefined, [], true);
        };
        const assertCurrent = () => {
          localBase();
          const refreshed = invokeSource(readOriginalMainDshClock, undefined, [
            source,
            owner,
            source,
          ]) as ReturnType<typeof readOriginalMainDshClock>;
          if (
            refreshed.projection.state !== "verified" ||
            accepted.clock.projection.state !== "verified" ||
            refreshed.projection.domainId !==
              accepted.clock.projection.domainId ||
            refreshed.projection.qualificationEpoch !==
              accepted.clock.projection.qualificationEpoch
          )
            aFail("DSH_A_PROPOSAL_STALE");
          currentClock = refreshed;
          assertLocal();
          body(
            frame,
            "admission_commit",
            context,
            () => {
              if (
                !acceptedCommandId &&
                aNumber(get("SELECT total_changes() AS changes")!.changes) !==
                  totalChanges
              )
                aFail("DSH_A_PROPOSAL_STALE");
              currentAdmissionBaseline(
                acceptedData.bindingId as string,
                acceptedData.mandateId as string,
              );
              if (acceptedCommandId) {
                const outbox = get(
                  "SELECT * FROM dsh_a_command_outbox WHERE scope_id=? AND command_id=?",
                  [accepted.basis.domainRow.scope_id, acceptedCommandId],
                );
                if (!outbox) aFail("DSH_A_COMMAND_NOT_FOUND");
                const original = authorityBody("dsh_a_command_outbox", outbox),
                  sent = original.command as DshARecord;
                if (
                  sent.operationKey !== command!.command.operationKey ||
                  sent.semanticPayloadHash !==
                    command!.command.semanticPayloadHash
                )
                  aFail("DSH_A_COMMAND_CONFLICT");
                const currentHead = readData(
                  "dsh_a_object_heads",
                  "object_id",
                  dshSourceObjectIdentity(
                    dshAObservation(accepted.input.envelope as DshARecord),
                  ),
                )!;
                const state = currentHead?.state as DshARecord | undefined,
                  value = state?.current as DshARecord | undefined,
                  originalInput = accepted.input.envelope as DshARecord;
                if (
                  !state ||
                  state.freeze !== null ||
                  !value ||
                  value.providerRevision !== originalInput.providerRevision ||
                  value.contentHash !== originalInput.contentHash
                )
                  aFail("DSH_A_INPUT_NOT_CURRENT");
              }
              invokeSource(currentClock.assertCurrent, undefined, [], true);
              return { ok: true };
            },
            "snapshot",
          );
          assertLocal();
        };
        const limits = accepted.basis.mandate.limits,
          scope = accepted.basis.scope,
          domain = accepted.basis.domain;
        const account = observed.status.account;
        const initialTokens = aMinimum(
            limits.maxTokens,
            account.token_limit - account.spent_tokens - account.held_tokens,
          ),
          initialCostMicros = aMinimum(
            limits.maxCostMinor,
            account.cost_limit - account.spent_cost - account.held_cost,
          );
        if (
          !aInteger(initialTokens) ||
          initialTokens <= 0 ||
          !aInteger(initialCostMicros) ||
          initialCostMicros <= 0
        )
          aFail("DSH_A_BUDGET_EXHAUSTED");
        const view = aFreezeData({
          storageScope: scope,
          tenantId: (
            (accepted.input.envelope as DshARecord).thread as DshARecord
          ).tenantId,
          mandateId: accepted.basis.mandate.mandateId,
          mandateRevision: accepted.basis.mandate.revision,
          authorizationEpoch: accepted.basis.mandate.authorizationEpoch,
          budgetAuthorityHash: dshAHash([
            "dsh-a-budget-authority-v1",
            {
              storageScope: scope,
              principalId: domain.principalId,
              authorityId: domain.authorityId,
              authorityEpoch: domain.authorityEpoch,
            },
          ]),
          accountId: accepted.basis.mandate.budgetRef,
          bindingId: command!.bindingId,
          generation: 1,
          thread: accepted.snapshot.input.envelope.thread,
          initialTokens,
          initialCostMicros,
          deadline: instantMs(command!.command.executionDeadline as string),
          maxActiveWorks: limits.maxActiveWorks,
          maxDraftRequestsPerWork: limits.maxDraftRunsPerWork,
          command: {
            operationKey: command!.command.operationKey,
            semanticPayloadHash: command!.command.semanticPayloadHash,
            assessmentRef: command!.command.assessmentRef,
            purpose: "draft_admission",
          },
          assertCurrent,
          assertLocal,
        }) as unknown as DshDraftAdmissionRequestView;
        const proposal = aFreeze(Object.create(null));
        aApply(aWS, admissionProposals, [
          proposal,
          {
            realm: source,
            frame,
            context,
            data: acceptedData,
            calculation: accepted,
            view,
            accept(commandId: string) {
              if (acceptedCommandId && acceptedCommandId !== commandId)
                aFail("DSH_A_COMMAND_CONFLICT");
              acceptedCommandId = commandId;
            },
          },
        ]);
        return aFreeze({
          ok: true,
          state: "funding_required",
          proposal,
          suggestion: result.suggestion,
        });
      } finally {
        pending.delete(root);
        wake();
      }
    },
  };
}
