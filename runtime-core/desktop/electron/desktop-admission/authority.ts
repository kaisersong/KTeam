import { readDshAuthorityColdRow } from '../../../src/runtime/multi-agent/dsh-admission-cold-data.js';
import { classifySourceControl } from '../../../src/runtime/admission/evaluate.js';
import { dshSourceScopeKey } from '../../../src/runtime/multi-agent/dsh-source-configuration.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshAJson, dshAHash, type DshARecord } from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aJsonParse, aFail } from './intrinsics.js';
import type { AdmissionRuntime } from '../desktop-multi-agent-store.js';
import type { AdmissionRecords } from './records.js';

type Dependencies = Pick<
  AdmissionRuntime & AdmissionRecords,
  | 'writeOperation' | 'get' | 'all' | 'readData' | 'writeRow'
>;

export function createAuthorityRecords({
  writeOperation, get, all, readData, writeRow,
}: Dependencies) {
  function authorityWrite(
    table: Parameters<typeof writeRow>[0],
    key: DshARecord,
    index: DshARecord,
    value: DshARecord,
    replace = false,
  ) {
    if (table === "dsh_a_control_heads" && replace)
      assertPermissiveFenceSettled(key, value);
    writeRow(
      table,
      key,
      {
        ...index,
        body_hash: dshAHash(["dsh-a-authority-row-v1", table, value]),
      },
      value,
      replace,
    );
  }

  function assertPermissiveFenceSettled(key: DshARecord, next: DshARecord) {
    const value = next.value as DshARecord;
    const permissive =
      next.recordKind === "policy"
        ? next.axis === "mode"
          ? value.mode === "auto_draft"
          : value.allowed === true
        : next.axis === "source_auth" || next.axis === "mandate"
          ? value.status === "active"
          : next.axis === "egress"
            ? value.enabled === true
            : next.axis === "readonly";
    if (!permissive) return;
    // Never cover an accepted, unconfirmed B fence with a later allow. Check
    // all prior targets as well as the immediate head, so a cold WIP history
    // cannot turn an already superseded narrowing into an acknowledgement.
    const targets = all(
      "SELECT t.*,c.target_epoch guard_epoch FROM dsh_a_control_targets t JOIN dsh_a_control_operations c ON c.scope_id=t.scope_id AND c.operation_id=t.operation_id JOIN dsh_a_owner_domains o ON o.scope_id=t.scope_id AND o.owner_domain=t.owner_domain WHERE t.scope_id=? AND c.control_id=? AND o.owner_kind='work' ORDER BY c.target_epoch,t.operation_id,t.owner_domain",
      [key.scope_id, key.control_id],
    );
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i]!,
        target = authorityBody("dsh_a_control_targets", row);
      if (
        target.controlId !== key.control_id ||
        target.operationId !== row.operation_id ||
        target.ownerDomain !== row.owner_domain ||
        target.epoch !== row.guard_epoch
      )
        aFail("DSH_A_CONTROL_CONFLICT");
      const receiptRow = get(
        "SELECT * FROM dsh_a_control_domain_receipts WHERE scope_id=? AND operation_id=? AND owner_domain=?",
        [key.scope_id, row.operation_id, row.owner_domain],
      );
      if (!receiptRow) aFail("DSH_A_FENCE_PENDING");
      const receipt = authorityBody(
        "dsh_a_control_domain_receipts",
        receiptRow,
      );
      if (
        receipt.controlId !== target.controlId ||
        receipt.operationId !== target.operationId ||
        receipt.ownerDomain !== target.ownerDomain ||
        receipt.epoch !== target.epoch ||
        receipt.canonicalHash !== target.canonicalHash
      )
        aFail("DSH_A_CONTROL_CONFLICT");
    }
  }

  function sourceControlRecord(
    scopeId: unknown,
    inputId: string,
    proofVersion: number,
    scanId: string,
    verifiedSnapshot: boolean,
  ) {
    const stored = readData("dsh_a_inbox", "input_id", inputId);
    if (!stored) aFail("DSH_A_INPUT_NOT_FOUND");
    const envelope = stored.envelope as DshARecord;
    if (envelope.kind !== "snapshot" && envelope.kind !== "deleted") return;
    const observation = { schemaVersion: 1, inputId, ...envelope };
    const evidence =
      verifiedSnapshot && envelope.kind === "snapshot"
        ? {
            state: "known",
            value: {
              thread: envelope.thread,
              objectKind: envelope.objectKind,
              objectId: envelope.objectId,
              providerRevision: envelope.providerRevision,
              contentHash: envelope.contentHash,
              proofRef: "dsh-source-scan:" + scanId,
              sourceBindingVersion: 1,
              kind: "verified_snapshot",
            },
          }
        : { state: "unknown", reason: "producer_unavailable" };
    const classification = classifySourceControl({
      envelope: observation,
      controlEvidence: evidence,
    });
    const value = {
      schemaVersion: 1,
      scopeId,
      inputId,
      proofVersion,
      scanId,
      disposition: classification.disposition,
      reasonCodes: classification.reasonCodes,
      commandId: null,
    };
    const old = get(
      "SELECT data_json FROM dsh_a_source_control_receipts WHERE scope_id=? AND input_id=? AND proof_version=?",
      [scopeId, inputId, proofVersion],
    );
    if (old) return;
    authorityWrite(
      "dsh_a_source_control_receipts",
      { scope_id: scopeId, input_id: inputId, proof_version: proofVersion },
      { disposition: classification.disposition, command_id: null },
      value,
    );
  }

  function userLeaf(
    scopeId: unknown,
    scope: unknown,
    identity: DshARecord,
    kind: string,
    value: DshARecord,
  ) {
    const scopeKey = dshSourceScopeKey(scope, identity),
      controlId =
        "dsh-leaf:" + dshAHash(["dsh-authorization-leaf-v1", scopeKey, kind]);
    const oldRow = get(
      "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND control_id=?",
      [scopeId, controlId],
    );
    if (oldRow) {
      const old = captureIpcData(
        aJsonParse(oldRow.data_json as string),
      ) as DshARecord;
      if (dshAJson(old.value) === dshAJson(value)) {
        controlTargets(scopeId, old);
        return old;
      }
    }
    const epoch = oldRow ? aNumber(oldRow.epoch) + 1 : 1,
      revision = oldRow ? aNumber(oldRow.revision) + 1 : 1,
      canonicalHash = dshAHash(["dsh-a-leaf-value-v1", kind, value]);
    const operationId = dshAHash([
      "dsh-a-user-leaf-v1",
      scopeId,
      scopeKey,
      kind,
      epoch,
    ]);
    const head = {
      schemaVersion: 1,
      controlId,
      scopeKey,
      identity,
      recordKind: "leaf",
      axis: kind,
      epoch,
      revision,
      operationId,
      value,
    };
    const operation = {
      schemaVersion: 1,
      operationId,
      controlId,
      scopeKey,
      recordKind: "leaf",
      axis: kind,
      targetEpoch: epoch,
      previousRevision: oldRow ? oldRow.revision : 0,
      canonicalHash,
      domainsHash: dshAHash([]),
      semanticKey: operationId,
      head,
    };
    const previous = writeOperation.kind;
    writeOperation.kind = "control";
    try {
      authorityWrite(
        "dsh_a_control_operations",
        { scope_id: scopeId, operation_id: operationId },
        {
          control_id: controlId,
          scope_key: scopeKey,
          record_kind: "leaf",
          axis_or_leaf: kind,
          target_epoch: epoch,
          previous_revision: operation.previousRevision,
          canonical_hash: canonicalHash,
          domains_hash: operation.domainsHash,
          semantic_key: operationId,
        },
        operation,
      );
      authorityWrite(
        "dsh_a_control_heads",
        { scope_id: scopeId, control_id: controlId },
        {
          scope_key: scopeKey,
          record_kind: "leaf",
          axis_or_leaf: kind,
          epoch,
          revision,
          operation_id: operationId,
        },
        head,
        Boolean(oldRow),
      );
      controlTargets(scopeId, head);
    } finally {
      writeOperation.kind = previous;
    }
    return head;
  }

  function ownerControlCommand(head: DshARecord, scope: unknown) {
    const leaf = head.recordKind === "leaf";
    return {
      scope,
      type: leaf ? "leaf" : "policy",
      identity: head.identity,
      ...(leaf ? { factKind: head.axis } : { axis: head.axis }),
      epoch: head.epoch,
      value: head.ownerValue ?? head.value,
      authorityRef: "dsh-a-control:" + head.operationId,
    };
  }

  function controlTargets(scopeId: unknown, head: DshARecord) {
    const domainRow = get(
      "SELECT data_json FROM dsh_a_domains WHERE scope_id=?",
      [scopeId],
    );
    if (!domainRow) aFail("DSH_A_DOMAIN_REQUIRED");
    const domain = captureIpcData(
      aJsonParse(domainRow.data_json as string),
    ) as DshARecord;
    const owners = all(
      "SELECT * FROM dsh_a_owner_domains WHERE scope_id=? ORDER BY owner_domain",
      [scopeId],
    );
    for (let i = 0; i < owners.length; i++) {
      const ownerRow = owners[i]!,
        ownerDomain = ownerRow.owner_domain;
      if (
        get(
          "SELECT data_json FROM dsh_a_control_targets WHERE scope_id=? AND operation_id=? AND owner_domain=?",
          [scopeId, head.operationId, ownerDomain],
        )
      )
        continue;
      const target = {
        schemaVersion: 1,
        scopeId,
        operationId: head.operationId,
        ownerDomain,
        controlId: head.controlId,
        epoch: head.epoch,
        canonicalHash: dshAHash(head.value),
        command: ownerControlCommand(head, domain.storageScope),
      };
      authorityWrite(
        "dsh_a_control_targets",
        {
          scope_id: scopeId,
          operation_id: head.operationId,
          owner_domain: ownerDomain,
        },
        {},
        target,
      );
      const ownerRegistration=authorityBody("dsh_a_owner_domains",ownerRow);
      if (ownerRow.owner_kind === "work" || ownerRegistration.writerProfile === "broker_dsh_control_v1") {
        const delivery = {
          schemaVersion: 1,
          scopeId,
          operationId: head.operationId,
          ownerDomain,
          revision: 1,
          fencingToken: 1,
          state: "pending",
        };
        authorityWrite(
          "dsh_a_control_delivery_heads",
          {
            scope_id: scopeId,
            operation_id: head.operationId,
            owner_domain: ownerDomain,
          },
          { revision: 1, fencing_token: 1, delivery_state: "pending" },
          delivery,
        );
      } else {
        // Same original Native transaction installs this A owner's fence. This
        // is a local causal receipt, never an external B acknowledgement.
        const receiptId =
          "dsh-a-local-control-receipt:" +
          dshAHash([
            "dsh-a-local-control-receipt-v1",
            scopeId,
            head.operationId,
            ownerDomain,
          ]);
        const receipt = {
          schemaVersion: 1,
          scopeId,
          operationId: head.operationId,
          ownerDomain,
          receiptId,
          controlId: head.controlId,
          epoch: head.epoch,
          canonicalHash: target.canonicalHash,
          kind: "same_native_control_commit",
        };
        authorityWrite(
          "dsh_a_control_domain_receipts",
          {
            scope_id: scopeId,
            operation_id: head.operationId,
            owner_domain: ownerDomain,
          },
          { receipt_id: receiptId, receipt_hash: dshAHash(receipt) },
          receipt,
        );
      }
    }
  }

  function authorityBody(
    table: Parameters<typeof writeRow>[0],
    row: DshARecord,
  ): DshARecord {
    return readDshAuthorityColdRow(table, row);
  }

  return {
    authorityWrite, sourceControlRecord, userLeaf, controlTargets, authorityBody,
  };
}

export type AuthorityRecords = ReturnType<typeof createAuthorityRecords>;
