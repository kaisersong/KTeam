import { instantMs } from '../../../src/runtime/admission/parse.js';
import { readOriginalKSwarmDshReply } from '../kswarm-service.js';
import type { KSwarmDshReplyView } from '../../../src/runtime/conversation-activity/owned-kswarm-business.js';
import {
  readOriginalMainDshBootstrapAuthority, readOriginalDshAdmissionReferences,
} from '../main-dsh-bootstrap-authority.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import {
  dshAJson, dshAHash, dshAFields, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { assertStandardIpcPromise } from '../../../src/runtime/verification/native-ipc-promise.js';
import { aNumber, aApply, aPromise, aArray, aInteger, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'ownerBinding' | 'pending' | 'writeOperation' | 'wake' | 'retain'
  | 'local' | 'invokeSource' | 'get' | 'requireProfile' | 'authorityWrite'
  | 'authorityBody' | 'matchesOwnerBasisInput' | 'body'
>;

export function createOwnerReceipts({
  owner, source, ownerBinding, pending, writeOperation, wake, retain, local, invokeSource, get,
  requireProfile, authorityWrite, authorityBody, matchesOwnerBasisInput, body,
}: Dependencies) {
  return {
    async importOwnerReceipt(frame: object, context: unknown) {
      local();
      const root = {};
      pending.add(root);
      let view: KSwarmDshReplyView | undefined;
      try {
        if (!ownerBinding) aFail("DSH_A_OWNER_BINDING_REQUIRED");
        const refs = invokeSource(
          readOriginalDshAdmissionReferences,
          undefined,
          [source, frame, "owner_reconcile"],
        ) as { ownerObservation?: object };
        if (!refs.ownerObservation) aFail("DSH_A_OWNER_BASIS_REQUIRED");
        view = invokeSource(readOriginalKSwarmDshReply, undefined, [
          ownerBinding.service,
          ownerBinding.admission,
          refs.ownerObservation,
        ]) as KSwarmDshReplyView;
        const tail = aApply(view.waitKnown, undefined, []);
        retain(tail, aPromise(tail) ? "promise" : "unknown");
        assertStandardIpcPromise(tail, "DSH_A_OWNER_FATE_UNCONFIRMED");
        await (tail as Promise<void>);
        return body(frame, "owner_reconcile", context, (opened) => {
          requireProfile();
          const data = (
            opened as { request: DshARecord; reply: KSwarmDshReplyView }
          ).request;
          view = (opened as { request: DshARecord; reply: KSwarmDshReplyView })
            .reply;
          dshAFields(data, ["commandId"]);
          if (typeof data.commandId !== "string")
            aFail("DSH_A_COMMAND_NOT_FOUND");
          // Settlement authenticates the original reply and Native A lifetime.
          // It never resurrects the old generating Source/current permission.
          const native = invokeSource(
            readOriginalMainDshBootstrapAuthority,
            undefined,
            [source, owner, source],
          ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
          invokeSource(native.assertCurrent, undefined, [], true);
          invokeSource(view!.assertKnown, undefined, [], true);
          if (
            (view!.operation !== "read_dsh_basis" &&
              view!.operation !== "apply_dsh_command" &&
              view!.operation !== "prepare_dsh_slot") ||
            dshAJson(view!.scope) !== dshAJson(ownerBinding!.scope)
          )
            aFail("DSH_A_OWNER_BASIS_REQUIRED");
          const outboxRow = get(
            "SELECT * FROM dsh_a_command_outbox WHERE command_id=?",
            [data.commandId],
          );
          if (!outboxRow) aFail("DSH_A_COMMAND_NOT_FOUND");
          const outbox = authorityBody("dsh_a_command_outbox", outboxRow),
            command = outbox.command as DshARecord,
            wire = captureIpcData(view!.input) as DshARecord;
          const outcome = captureIpcData(view!.output) as DshARecord;
          if (
            view!.operation !== "read_dsh_basis" ||
            (outcome.receipt as DshARecord | undefined)?.result === "blocked"
          ) {
            const output = outcome,
              receipt = output.receipt as DshARecord;
            if (
              output.ok !== false ||
              !receipt ||
              receipt.kind !== "dsh_command" ||
              receipt.result !== "blocked" ||
              (view!.operation === "read_dsh_basis"
                ? !matchesOwnerBasisInput(wire, command)
                : dshAJson(wire.data) !== dshAJson(command)) ||
              dshAJson(receipt.command) !== dshAJson(command) ||
              receipt.commandId !== command.commandId ||
              receipt.operationKey !== command.operationKey ||
              receipt.semanticPayloadHash !== command.semanticPayloadHash ||
              !aArray(receipt.consumedInputIds) ||
              receipt.consumedInputIds.length !== 0 ||
              (view!.operation !== "read_dsh_basis" &&
                (view!.operation === "prepare_dsh_slot") !==
                  (command.action === "prepare_draft"))
            )
              aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
            const registrationRow = get(
              "SELECT * FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",
              [outboxRow.scope_id, outboxRow.target_domain],
            );
            if (!registrationRow) aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
            const registration = authorityBody(
                "dsh_a_owner_domains",
                registrationRow,
              ),
              plain = captureIpcData(receipt) as DshARecord;
            delete plain.recordDigest;
            const workId =
              "dsh-work:" +
              dshAHash(["dsh-work-v1", command.scope, command.thread, 1]);
            if (
              receipt.contract !== "dsh_owner_admission_v1" ||
              receipt.schemaVersion !== 1 ||
              receipt.writerStoreId !== registration.storeId ||
              receipt.projectId !== workId ||
              receipt.ownerWorkId !== workId ||
              dshAJson(receipt.scope) !== dshAJson(command.scope) ||
              receipt.recordDigest !== dshAHash(["dsh-record-v1", plain])
            )
              aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
            const value = {
              schemaVersion: 1,
              scopeId: outboxRow.scope_id,
              acceptedCommandId: command.commandId,
              receiptId: receipt.id,
              ownerReceiptCommandId: command.commandId,
              operationKey: command.operationKey,
              semanticPayloadHash: command.semanticPayloadHash,
              receipt,
              basis: null,
              ownerDomain: outboxRow.target_domain,
            };
            const previous = get(
              "SELECT * FROM dsh_a_owner_receipts WHERE scope_id=? AND command_id=?",
              [outboxRow.scope_id, command.commandId],
            );
            if (previous) {
              if (
                dshAJson(
                  authorityBody("dsh_a_owner_receipts", previous).receipt,
                ) !== dshAJson(receipt)
              )
                aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
            } else
              authorityWrite(
                "dsh_a_owner_receipts",
                { scope_id: outboxRow.scope_id, command_id: command.commandId },
                { receipt_id: receipt.id, receipt_hash: receipt.recordDigest },
                value,
              );
            const delivery = get(
              "SELECT * FROM dsh_a_delivery_heads WHERE scope_id=? AND command_id=?",
              [outboxRow.scope_id, command.commandId],
            );
            if (!delivery) aFail("DSH_A_DELIVERY_CONFLICT");
            if (delivery.delivery_state !== "receipt_observed") {
              const prior = authorityBody("dsh_a_delivery_heads", delivery),
                next = {
                  ...prior,
                  revision: aNumber(delivery.revision) + 1,
                  state: "receipt_observed",
                };
              const kind = writeOperation.kind;
              writeOperation.kind = "delivery";
              try {
                authorityWrite(
                  "dsh_a_delivery_heads",
                  {
                    scope_id: outboxRow.scope_id,
                    command_id: command.commandId,
                  },
                  {
                    revision: next.revision,
                    fencing_token: delivery.fencing_token,
                    delivery_state: "receipt_observed",
                  },
                  next,
                  true,
                );
              } finally {
                writeOperation.kind = kind;
              }
            }
            return {
              ok: true,
              state: "blocked",
              receipt: value,
              replayed: Boolean(previous),
            };
          }
          if (!matchesOwnerBasisInput(wire, command))
            aFail("DSH_A_OWNER_BASIS_CONFLICT");
          const output = captureIpcData(view!.output) as DshARecord,
            basis = output.basis as DshARecord;
          if (
            output.ok !== true ||
            !basis ||
            basis.schemaVersion !== 1 ||
            !aInteger(basis.nativeRevision) ||
            aNumber(basis.nativeRevision) < 0
          )
            aFail("DSH_A_OWNER_BASIS_CONFLICT");
          const receipt = basis.commandReceipt as DshARecord,
            operation = basis.appliedOperation as DshARecord,
            binding = basis.binding as DshARecord,
            creation = basis.createRecord as DshARecord,
            control = basis.control as DshARecord,
            workGuard = basis.workGuard as DshARecord;
          const registrationRow = get(
            "SELECT * FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",
            [outboxRow.scope_id, outboxRow.target_domain],
          );
          if (!registrationRow) aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
          const registration = authorityBody(
              "dsh_a_owner_domains",
              registrationRow,
            ),
            workId =
              "dsh-work:" +
              dshAHash(["dsh-work-v1", command.scope, command.thread, 1]);
          const records = [
            receipt,
            operation,
            binding,
            creation,
            control,
            workGuard,
          ];
          for (let i = 0; i < records.length; i++) {
            const record = records[i];
            if (!record) aFail("DSH_A_OWNER_BASIS_CONFLICT");
            const plain = captureIpcData(record) as DshARecord;
            delete plain.recordDigest;
            if (
              record.schemaVersion !== 1 ||
              record.contract !== "dsh_owner_admission_v1" ||
              record.writerStoreId !== registration.storeId ||
              record.projectId !== workId ||
              dshAJson(record.scope) !== dshAJson(command.scope) ||
              record.recordDigest !== dshAHash(["dsh-record-v1", plain])
            )
              aFail("DSH_A_OWNER_BASIS_CONFLICT");
          }
          const reported = receipt.command as DshARecord;
          if (
            receipt.kind !== "dsh_command" ||
            receipt.result !== "applied" ||
            receipt.ownerWorkId !== workId ||
            receipt.operationKey !== command.operationKey ||
            receipt.semanticPayloadHash !== command.semanticPayloadHash ||
            dshAJson(reported.scope) !== dshAJson(command.scope) ||
            dshAJson(reported.thread) !== dshAJson(command.thread) ||
            reported.bindingId !== command.bindingId ||
            reported.generation !== 1 ||
            reported.action !== command.action ||
            operation.commandReceiptId !== receipt.id ||
            operation.semanticPayloadHash !== command.semanticPayloadHash ||
            binding.bindingId !== command.bindingId ||
            binding.generation !== 1 ||
            dshAJson(binding.thread) !== dshAJson(command.thread) ||
            binding.threadKey !==
              "dsh-thread:" + dshAHash(["dsh-thread-v1", command.thread])
          )
            aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
          if (reported.commandId === command.commandId) {
            if (reported.attemptPayloadHash !== command.attemptPayloadHash)
              aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
          } else {
            const original = get(
              "SELECT * FROM dsh_a_command_outbox WHERE scope_id=? AND command_id=?",
              [outboxRow.scope_id, reported.commandId],
            );
            if (
              !original ||
              original.operation_key !== command.operationKey ||
              original.semantic_hash !== command.semanticPayloadHash
            )
              aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
          }
          const consumed = receipt.consumedInputIds,
            preparingDraft = command.action === "prepare_draft";
          if (
            !Array.isArray(consumed) ||
            (preparingDraft
              ? consumed.length !== 0
              : consumed.length !== 1 || consumed[0] !== command.inputId) ||
            !aInteger(receipt.ownerVersion) ||
            aNumber(receipt.ownerVersion) < 1 ||
            !aInteger(receipt.inputSetRevision) ||
            aNumber(receipt.inputSetRevision) < 1 ||
            aNumber(control.ownerVersion) < aNumber(receipt.ownerVersion) ||
            aNumber(control.inputSetRevision) <
              aNumber(receipt.inputSetRevision)
          )
            aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
          if (preparingDraft) {
            const expectedSlot =
              "dsh-draft:" +
              dshAHash([
                "dsh-draft-commit-v1",
                command.scope,
                workId,
                command.bindingId,
                1,
                command.inputSetRevision,
                command.assessmentHash,
              ]);
            if (
              receipt.slotId !== expectedSlot ||
              operation.slotId !== expectedSlot ||
              receipt.inputSetRevision !== command.inputSetRevision
            )
              aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
          }
          if (
            !aInteger(basis.projectCreatedAt) ||
            aNumber(basis.projectCreatedAt) < 0 ||
            instantMs(control.workCreatedAt as string) !==
              basis.projectCreatedAt ||
            workGuard.id !== control.workGuardId
          )
            aFail("DSH_A_OWNER_BASIS_CONFLICT");
          const workRow = get(
            "SELECT * FROM dsh_a_work_bindings WHERE scope_id=? AND binding_id=?",
            [outboxRow.scope_id, command.bindingId],
          );
          if (!workRow) aFail("DSH_A_BINDING_CAS_CONFLICT");
          const acceptedBinding = authorityBody("dsh_a_work_bindings", workRow),
            canonical =
              command.action === "create_draft_work"
                ? (command.canonical as DshARecord)
                : null;
          if (
            (canonical &&
              (canonical.inputId !== workRow.canonical_initial_input_id ||
                canonical.createManifestHash !==
                  workRow.canonical_manifest_hash)) ||
            creation.canonicalInputId !== workRow.canonical_initial_input_id ||
            creation.canonicalCreateManifestHash !==
              workRow.canonical_manifest_hash
          )
            aFail("DSH_A_CANONICAL_CONFLICT");
          const value = {
            schemaVersion: 1,
            scopeId: outboxRow.scope_id,
            acceptedCommandId: command.commandId,
            receiptId: receipt.id,
            ownerReceiptCommandId: reported.commandId,
            operationKey: receipt.operationKey,
            semanticPayloadHash: receipt.semanticPayloadHash,
            receipt,
            basis,
            ownerDomain: outboxRow.target_domain,
          };
          const previous = get(
            "SELECT * FROM dsh_a_owner_receipts WHERE scope_id=? AND command_id=?",
            [outboxRow.scope_id, command.commandId],
          );
          if (previous) {
            const old = authorityBody("dsh_a_owner_receipts", previous);
            if (dshAJson(old.receipt) !== dshAJson(receipt))
              aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
            return { ok: true, receipt: old, replayed: true };
          }
          authorityWrite(
            "dsh_a_owner_receipts",
            { scope_id: outboxRow.scope_id, command_id: command.commandId },
            { receipt_id: receipt.id, receipt_hash: receipt.recordDigest },
            value,
          );
          if (workRow.transport_kind === "reserved") {
            const next = {
              ...acceptedBinding,
              version: aNumber(workRow.revision) + 1,
              transport: {
                kind: "bound",
                ownerWorkId: workId,
                ownerVersion: receipt.ownerVersion,
                workCreatedAt: control.workCreatedAt,
                workExecutionDeadline: control.executionDeadline,
              },
            };
            const previous = writeOperation.kind;
            writeOperation.kind = "receipt";
            try {
              authorityWrite(
                "dsh_a_work_bindings",
                { scope_id: outboxRow.scope_id, binding_id: command.bindingId },
                {
                  source_binding_id: workRow.source_binding_id,
                  stable_thread_key: workRow.stable_thread_key,
                  generation: 1,
                  mandate_id: workRow.mandate_id,
                  revision: next.version,
                  transport_kind: "bound",
                  create_command_id: workRow.create_command_id,
                  canonical_initial_input_id:
                    workRow.canonical_initial_input_id,
                  canonical_manifest_hash: workRow.canonical_manifest_hash,
                },
                next,
                true,
              );
            } finally {
              writeOperation.kind = previous;
            }
          }
          const deliveryRow = get(
            "SELECT * FROM dsh_a_delivery_heads WHERE scope_id=? AND command_id=?",
            [outboxRow.scope_id, command.commandId],
          );
          if (!deliveryRow) aFail("DSH_A_DELIVERY_CONFLICT");
          const delivery = authorityBody("dsh_a_delivery_heads", deliveryRow),
            next = {
              ...delivery,
              revision: aNumber(deliveryRow.revision) + 1,
              state: "receipt_observed",
            };
          const previousKind = writeOperation.kind;
          writeOperation.kind = "delivery";
          try {
            authorityWrite(
              "dsh_a_delivery_heads",
              { scope_id: outboxRow.scope_id, command_id: command.commandId },
              {
                revision: next.revision,
                fencing_token: deliveryRow.fencing_token,
                delivery_state: "receipt_observed",
              },
              next,
              true,
            );
          } finally {
            writeOperation.kind = previousKind;
          }
          invokeSource(native.assertLocal, undefined, [], true);
          invokeSource(view!.assertKnown, undefined, [], true);
          return {
            ok: true,
            receipt: value,
            bindingId: command.bindingId,
            ownerWorkId: workId,
          };
        });
      } finally {
        pending.delete(root);
        wake();
      }
    },
  };
}
