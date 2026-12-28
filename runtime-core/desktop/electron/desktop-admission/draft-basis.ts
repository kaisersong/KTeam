import { assertOriginalMainDshPhysicalCompositionCached } from '../main-dsh-physical-composition.js';
import { instantMs } from '../../../src/runtime/admission/parse.js';
import type { KSwarmDshReplyView } from '../../../src/runtime/conversation-activity/owned-kswarm-business.js';
import { localObject, githubReadHash } from '../../../src/runtime/multi-agent/dsh-github-read-data.js';
import { readOriginalMainDshClock } from '../main-dsh-bootstrap-authority.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshSourceObjectIdentity } from '../dsh-source-object-head.js';
import {
  validateDshAStoredBody, dshAJson, dshAHash, dshAObservation, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aArray, aJsonParse, aPush, aFreezeData, aFail } from './intrinsics.js';
import type { AdmissionRuntime } from '../desktop-multi-agent-store.js';
import type { AdmissionRecords } from './records.js';
import type { AuthorityRecords } from './authority.js';
import type { AdmissionBaseline } from './baseline.js';

type Dependencies = Pick<
  AdmissionRuntime & AdmissionRecords & AuthorityRecords & AdmissionBaseline,
  | 'owner' | 'source' | 'budgetBinding' | 'ownerBinding' | 'invokeSource' | 'get'
  | 'readData' | 'authorityBody' | 'currentAdmissionBaseline'
>;

export function createDraftBasis({
  owner, source, budgetBinding, ownerBinding, invokeSource, get, readData, authorityBody,
  currentAdmissionBaseline,
}: Dependencies) {
  function assertPhysicalComposition(realm: unknown, binding: NonNullable<AdmissionRuntime['budgetBinding']>) {
    invokeSource(assertOriginalMainDshPhysicalCompositionCached, undefined, [
      realm, owner, binding.runtime, binding.source,
    ]);
  }

  function ownerBasisInput(command: DshARecord, withCommandId = false) {
    return {
      data: {
        scope: command.scope,
        thread: command.thread,
        bindingId: command.bindingId,
        generation: 1,
        operationKey: command.operationKey,
        ...(withCommandId ? { commandId: command.commandId } : {}),
      },
      budget: null,
    };
  }

  function matchesOwnerBasisInput(input: unknown, command: DshARecord) {
    const bytes = dshAJson(input);
    return (
      bytes === dshAJson(ownerBasisInput(command)) ||
      bytes === dshAJson(ownerBasisInput(command, true))
    );
  }

  function draftPreparationBasis(commandId: string, view: KSwarmDshReplyView) {
    if (!ownerBinding || !budgetBinding) aFail("DSH_A_OWNER_BINDING_REQUIRED");
    invokeSource(view.assertKnown, undefined, [], true);
    if (
      view.operation !== "read_dsh_basis" ||
      dshAJson(view.scope) !== dshAJson(ownerBinding.scope)
    )
      aFail("DSH_A_OWNER_BASIS_REQUIRED");
    const outboxRow = get(
      "SELECT * FROM dsh_a_command_outbox WHERE command_id=?",
      [commandId],
    );
    if (!outboxRow) aFail("DSH_A_COMMAND_NOT_FOUND");
    const outbox = authorityBody("dsh_a_command_outbox", outboxRow),
      command = outbox.command as DshARecord;
    if (
      command.commandId !== commandId ||
      (command.action !== "create_draft_work" &&
        command.action !== "append_input")
    )
      aFail("DSH_A_DRAFT_COMMAND_REQUIRED");
    const registered = get(
      "SELECT * FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",
      [outboxRow.scope_id, outboxRow.target_domain],
    );
    const importedRow = get(
      "SELECT * FROM dsh_a_owner_receipts WHERE scope_id=? AND command_id=?",
      [outboxRow.scope_id, commandId],
    );
    if (!registered || !importedRow) aFail("DSH_A_OWNER_RECEIPT_REQUIRED");
    const registration = authorityBody("dsh_a_owner_domains", registered),
      imported = authorityBody("dsh_a_owner_receipts", importedRow);
    const wire = captureIpcData(view.input) as DshARecord;
    if (!matchesOwnerBasisInput(wire, command))
      aFail("DSH_A_OWNER_BASIS_CONFLICT");
    const output = captureIpcData(view.output) as DshARecord,
      b = output.basis as DshARecord;
    if (output.ok !== true || !b || b.schemaVersion !== 1)
      aFail("DSH_A_OWNER_BASIS_CONFLICT");
    const workId =
      "dsh-work:" + dshAHash(["dsh-work-v1", command.scope, command.thread, 1]);
    const records = [
      b.commandReceipt,
      b.appliedOperation,
      b.binding,
      b.createRecord,
      b.control,
      b.workGuard,
    ];
    for (let i = 0; i < records.length; i++) {
      const row = records[i] as DshARecord;
      if (!row) aFail("DSH_A_OWNER_BASIS_CONFLICT");
      const plain = captureIpcData(row) as DshARecord;
      delete plain.recordDigest;
      if (
        row.schemaVersion !== 1 ||
        row.contract !== "dsh_owner_admission_v1" ||
        row.writerStoreId !== registration.storeId ||
        row.projectId !== workId ||
        dshAJson(row.scope) !== dshAJson(command.scope) ||
        row.recordDigest !== dshAHash(["dsh-record-v1", plain])
      )
        aFail("DSH_A_OWNER_BASIS_CONFLICT");
    }
    if (dshAJson(imported.receipt) !== dshAJson(b.commandReceipt))
      aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
    const control = b.control as DshARecord,
      work = b.workGuard as DshARecord,
      binding = b.binding as DshARecord;
    if (
      binding.bindingId !== command.bindingId ||
      dshAJson(binding.thread) !== dshAJson(command.thread) ||
      control.stopped !== false ||
      control.generationClosed !== false ||
      control.completionLatch !== false ||
      work.mode !== "auto_draft" ||
      control.workGuardId !== work.id
    )
      aFail("DSH_A_WORK_CLOSED");
    const row = get(
      "SELECT * FROM dsh_a_work_bindings WHERE scope_id=? AND binding_id=?",
      [outboxRow.scope_id, command.bindingId],
    );
    if (!row || row.transport_kind !== "bound")
      aFail("DSH_A_OWNER_BINDING_REQUIRED");
    const localBinding = authorityBody("dsh_a_work_bindings", row);
    if ((localBinding.transport as DshARecord).ownerWorkId !== workId)
      aFail("DSH_A_OWNER_BINDING_CONFLICT");
    const sourceBindingId = (command.thread as DshARecord).sourceBindingId,
      mandateId = command.mandateId;
    if (typeof sourceBindingId !== "string" || typeof mandateId !== "string")
      aFail("DSH_A_SCOPE_CONFLICT");
    const baseline = currentAdmissionBaseline(sourceBindingId, mandateId);
    if (
      baseline.domain.state !== "active" ||
      baseline.mandate.revision !== command.mandateRevision ||
      baseline.mandate.authorizationEpoch !== command.authorizationEpoch ||
      dshAJson((baseline.configuration.binding as DshARecord).authScope) !==
        dshAJson(command.authScope)
    )
      aFail("DSH_A_WORK_AUTHORITY_CHANGED");
    const policies = (command.controlGuards as DshARecord)
        .policies as DshARecord[],
      leaves = (command.controlGuards as DshARecord).leaves as DshARecord[];
    const allHeads: DshARecord[] = [];
    for (let i = 0; i < baseline.heads.length; i++)
      aPush(allHeads, baseline.heads[i]!);
    for (let i = 0; i < allHeads.length; i++) {
      const head = allHeads[i]!;
      let matched = false;
      const refs = head.recordKind === "leaf" ? leaves : policies;
      const receipt = get(
        "SELECT * FROM dsh_a_control_domain_receipts WHERE scope_id=? AND operation_id=? AND owner_domain=?",
        [outboxRow.scope_id, head.operationId, outboxRow.target_domain],
      );
      if (!receipt) aFail("DSH_A_BASELINE_UNCONFIRMED");
      const actual = authorityBody("dsh_a_control_domain_receipts", receipt)
        .ownerControl as DshARecord;
      for (let j = 0; j < refs.length; j++) {
        const ref = refs[j]!;
        if (
          head.recordKind === "leaf"
            ? ref.id === head.controlId
            : ref.scopeKey === head.scopeKey && ref.axis === head.axis
        ) {
          if (
            ref.epoch !== actual.epoch ||
            ref.canonicalHash !== actual.canonicalHash ||
            ref.controlRevision !== actual.revision
          )
            aFail("DSH_A_WORK_AUTHORITY_CHANGED");
          matched = true;
        }
      }
      if (!matched) aFail("DSH_A_WORK_AUTHORITY_CHANGED");
    }
    const clock = invokeSource(readOriginalMainDshClock, undefined, [
      source,
      owner,
      source,
    ]) as ReturnType<typeof readOriginalMainDshClock>;
    if (
      clock.projection.state !== "verified" ||
      clock.projection.nowMs >=
        instantMs(command.authorityValidUntil as string) ||
      clock.projection.nowMs >= instantMs(command.executionDeadline as string)
    )
      aFail("DSH_A_TIME_UNCONFIRMED");
    assertPhysicalComposition(source, budgetBinding);
    const ids = control.validInputIds;
    if (!aArray(ids) || !ids.length) aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
    const entries: DshARecord[] = [];
    for (let i = 0; i < ids.length; i++) {
      const input = readData("dsh_a_inbox", "input_id", ids[i] as string);
      if (!input) aFail("DSH_A_INPUT_NOT_FOUND");
      validateDshAStoredBody("dsh_a_inbox", input);
      const e = input.envelope as DshARecord;
      if (dshAJson(e.thread) !== dshAJson(command.thread))
        aFail("DSH_A_SCOPE_CONFLICT");
      const head = readData(
          "dsh_a_object_heads",
          "object_id",
          dshSourceObjectIdentity(dshAObservation(e)),
        ),
        state = head?.state as DshARecord | undefined,
        current = state?.current as DshARecord | undefined;
      if (
        !state ||
        state.freeze !== null ||
        !current ||
        current.contentHash !== e.contentHash ||
        current.providerRevision !== e.providerRevision
      )
        aFail("DSH_A_INPUT_NOT_CURRENT");
      const acceptedRow = get(
        "SELECT o.* FROM dsh_a_command_outbox o JOIN dsh_a_owner_receipts r ON r.scope_id=o.scope_id AND r.command_id=o.command_id WHERE o.scope_id=? AND o.binding_id=? AND o.input_id=?",
        [outboxRow.scope_id, command.bindingId, ids[i]],
      );
      if (!acceptedRow) aFail("DSH_A_INPUT_NOT_CONSUMED");
      const accepted = authorityBody("dsh_a_command_outbox", acceptedRow)
          .command as DshARecord,
        manifest = (accepted.evidence as DshARecord).manifest as DshARecord;
      const original = manifest.entries as DshARecord[];
      let entry: DshARecord | undefined;
      for (let j = 0; j < original.length; j++)
        if (original[j]!.inputId === ids[i]) {
          if (entry) aFail("DSH_A_INPUT_CONFLICT");
          entry = original[j];
        }
      if (
        !entry ||
        entry.contentHash !== e.contentHash ||
        entry.objectId !== e.objectId ||
        entry.revision !== e.providerRevision
      )
        aFail("DSH_A_INPUT_CONFLICT");
      aPush(entries, entry);
    }
    for (let i = 1; i < entries.length; i++) {
      const value = entries[i]!;
      let j = i;
      while (
        j > 0 &&
        (entries[j - 1]!.inputId as string) > (value.inputId as string)
      ) {
        entries[j] = entries[j - 1]!;
        j--;
      }
      entries[j] = value;
    }
    invokeSource(clock.assertLocal, undefined, [], true);
    return {
      outboxRow,
      outbox,
      command,
      basis: b,
      baseline,
      workId,
      entries,
      scopeId: outboxRow.scope_id as string,
      targetDomain: outboxRow.target_domain as string,
    };
  }

  function sourceBodies(manifest: DshARecord) {
    const rows: Array<{
      inputId: string;
      snapshotRef: string;
      objectKind: string;
      objectId: string;
      providerRevision: string;
      contentHash: string;
      title: string | null;
      body: string | null;
    }> = [];
    if (!Array.isArray(manifest.entries))
      aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
    for (let i = 0; i < manifest.entries.length; i++) {
      const entry = manifest.entries[i] as DshARecord,
        input = readData("dsh_a_inbox", "input_id", entry.inputId as string);
      if (!input) aFail("DSH_A_INPUT_NOT_FOUND");
      const envelope = input.envelope as DshARecord;
      const stored = get(
        "SELECT data_json,body_hash FROM dsh_a_source_snapshots WHERE snapshot_id=?",
        [envelope.snapshotRef],
      );
      if (!stored) aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
      const snapshot = captureIpcData(
        aJsonParse(stored.data_json as string),
      ) as DshARecord;
      const object = localObject(snapshot.object) as unknown as DshARecord;
      if (
        stored.body_hash !==
          githubReadHash("dsh-source-snapshot-v1", snapshot) ||
        snapshot.snapshotId !==
          "dsh-snapshot:" +
            githubReadHash("dsh-source-snapshot-v1", [
              snapshot.bindingId,
              snapshot.readAttemptId,
              snapshot.entryIndex,
              snapshot.role,
              object,
            ])
      )
        aFail("DSH_A_SOURCE_CONTENT_CONFLICT");
      if (
        !object ||
        snapshot.snapshotId !== envelope.snapshotRef ||
        snapshot.bindingId !==
          (envelope.thread as DshARecord).sourceBindingId ||
        object.objectKind !== envelope.objectKind ||
        object.objectId !== envelope.objectId ||
        object.contentHash !== envelope.contentHash ||
        entry.contentHash !== envelope.contentHash ||
        entry.revision !== envelope.providerRevision
      )
        aFail("DSH_A_SOURCE_CONTENT_CONFLICT");
      aPush(rows, {
        inputId: entry.inputId as string,
        snapshotRef: envelope.snapshotRef as string,
        objectKind: envelope.objectKind as string,
        objectId: envelope.objectId as string,
        providerRevision: envelope.providerRevision as string,
        contentHash: envelope.contentHash as string,
        title: object.title as string | null,
        body: object.body as string | null,
      });
    }
    return aFreezeData(rows);
  }

  return { matchesOwnerBasisInput, draftPreparationBasis, sourceBodies, assertPhysicalComposition };
}

export type DraftBasis = ReturnType<typeof createDraftBasis>;
