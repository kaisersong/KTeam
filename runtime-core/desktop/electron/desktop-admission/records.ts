import {
  validateGithubSourceRelations, readGithubSourceRow, type GithubSourceStorageRow,
} from '../../../src/runtime/multi-agent/dsh-github-source-storage.js';
import { readOriginalMainDshBootstrapAuthority } from '../main-dsh-bootstrap-authority.js';
import { readOriginalMainDshControl } from '../main-dsh-control-source.js';
import {
  DSH_A_AUTHORITY_PROFILE, DSH_A_AUTHORITY_DIGEST, DSH_A_AUTHORITY_TABLES,
} from '../../../src/runtime/multi-agent/dsh-admission-authority-data.js';
import { readCapturedGroupsSchema } from '../../../src/runtime/verification/groups-source-schema.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshSourceObjectIdentity, reduceDshSourceObjectHead } from '../dsh-source-object-head.js';
import {
  DSH_A_TABLES, DSH_A_PROFILE, DSH_A_DIGEST, dshAJson, dshAHash, dshAFields, dshAEnvelope,
  dshASourceKey, dshAInputKey, dshAProof, dshAObservation, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aOwn, aKeys, aJsonParse, aByteLength, aJoin, aPush, aInteger, aFail } from './intrinsics.js';
import type { AdmissionRuntime } from '../desktop-multi-agent-store.js';

type Dependencies = Pick<
  AdmissionRuntime,
  | 'owner' | 'source' | 'maxBytes' | 'reserveBytes' | 'checkGuard' | 'extendGuard' | 'local'
  | 'invokeSource' | 'get' | 'all' | 'run'
>;

export function createAdmissionRecords({
  owner, source, maxBytes, reserveBytes, checkGuard, extendGuard, local, invokeSource, get, all,
  run,
}: Dependencies) {
  function requireProfile() {
    const version = get("PRAGMA user_version")?.user_version;
    if (version !== 5 && version !== 6) aFail("DSH_A_PROFILE_REQUIRED");
    readCapturedGroupsSchema(
      all(
        "SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name",
      ) as unknown as Parameters<typeof readCapturedGroupsSchema>[0],
      version,
    );
    const row = get("SELECT * FROM dsh_a_profile WHERE singleton=1");
    if (
      row?.profile !==
        (version === 6 ? DSH_A_AUTHORITY_PROFILE : DSH_A_PROFILE) ||
      row.digest !== (version === 6 ? DSH_A_AUTHORITY_DIGEST : DSH_A_DIGEST)
    )
      aFail("DSH_A_PROFILE_INTEGRITY");
  }

  function readData(
    table:
      | (typeof DSH_A_TABLES)[number]
      | (typeof DSH_A_AUTHORITY_TABLES)[number],
    column: string,
    key: string,
  ) {
    const row = get(
      "SELECT data_json FROM " + table + " WHERE " + column + "=?",
      [key],
    );
    if (!row) return;
    return captureIpcData(aJsonParse(row.data_json as string)) as DshARecord;
  }

  function writeRow(
    table:
      | (typeof DSH_A_TABLES)[number]
      | (typeof DSH_A_AUTHORITY_TABLES)[number],
    keyFields: DshARecord,
    indexFields: DshARecord,
    data: DshARecord,
    replace = false,
  ) {
    const encoded = dshAJson(data),
      size = aByteLength(encoded);
    if (size > (table === "dsh_a_source_snapshots" ? 1024 * 1024 : 65536))
      aFail("DSH_A_RECORD_TOO_LARGE");
    let bytes = 0;
    for (let i = 1; i < DSH_A_TABLES.length; i++)
      bytes += aNumber(
        get(
          "SELECT coalesce(sum(logical_bytes),0) AS n FROM " + DSH_A_TABLES[i],
        )?.n ?? 0,
      );
    if (get("PRAGMA user_version")?.user_version === 6)
      for (let i = 0; i < DSH_A_AUTHORITY_TABLES.length; i++)
        bytes += aNumber(
          get(
            "SELECT coalesce(sum(logical_bytes),0) AS n FROM " +
              DSH_A_AUTHORITY_TABLES[i],
          )?.n ?? 0,
        );
    if (bytes + size > maxBytes - reserveBytes) aFail("DSH_A_METADATA_QUOTA");
    const columns = {
        ...keyFields,
        ...indexFields,
        data_json: encoded,
        logical_bytes: size,
      },
      names = aKeys(columns) as string[],
      values: unknown[] = [],
      marks: string[] = [],
      updates: string[] = [],
      where: string[] = [],
      keyValues: unknown[] = [],
      keys = aKeys(keyFields) as string[];
    for (let i = 0; i < names.length; i++) {
      const key = names[i]!;
      aPush(values, (columns as DshARecord)[key]);
      aPush(marks, "?");
      if (!aOwn(keyFields, key)) aPush(updates, key + "=excluded." + key);
    }
    for (let i = 0; i < keys.length; i++) {
      aPush(where, keys[i] + "=?");
      aPush(keyValues, keyFields[keys[i]!]);
    }
    const sql =
      "INSERT INTO " +
      table +
      "(" +
      aJoin(names) +
      ") VALUES(" +
      aJoin(marks) +
      ")" +
      (replace
        ? " ON CONFLICT(" + aJoin(keys) + ") DO UPDATE SET " + aJoin(updates)
        : "");
    if (aNumber(run(sql, values).changes) !== 1)
      aFail("DSH_A_WRITESET_UNCONFIRMED");
    let condition = "";
    for (let i = 0; i < where.length; i++) {
      if (i) condition += " AND ";
      condition += where[i];
    }
    const row = get(
      "SELECT data_json FROM " + table + " WHERE " + condition,
      keyValues,
    );
    if (row?.data_json !== encoded) aFail("DSH_A_WRITESET_UNCONFIRMED");
  }

  function recordBindingRevision(row: DshARecord) {
    if (get("PRAGMA user_version")?.user_version !== 6) return;
    const binding = row.binding as DshARecord,
      sourceKey = dshASourceKey(
        binding.provider,
        binding.authScope as DshARecord,
      );
    const body = {
      schemaVersion: 1,
      bindingId: binding.bindingId,
      bindingRevision: row.revision,
      sourceKey,
      binding,
    };
    const prior = get(
      "SELECT data_json FROM dsh_a_source_binding_revisions WHERE binding_id=? AND binding_revision=?",
      [binding.bindingId, row.revision],
    );
    if (prior) {
      if (prior.data_json !== dshAJson(body))
        aFail("DSH_A_BINDING_HISTORY_CONFLICT");
      return;
    }
    writeRow(
      "dsh_a_source_binding_revisions",
      { binding_id: binding.bindingId, binding_revision: row.revision },
      {
        source_key: sourceKey,
        body_hash: dshAHash([
          "dsh-a-authority-row-v1",
          "dsh_a_source_binding_revisions",
          body,
        ]),
      },
      body,
    );
  }

  function importInput(data: unknown) {
    requireProfile();
    dshAFields(data, [
      "bindingId",
      "expectedBindingRevision",
      "envelope",
      "comparison",
    ]);
    const binding = readData(
      "dsh_a_source_bindings",
      "binding_id",
      data.bindingId as string,
    );
    if (
      !binding ||
      binding.status !== "active" ||
      binding.revision !== data.expectedBindingRevision
    )
      aFail("DSH_A_BINDING_UNAVAILABLE");
    dshAEnvelope(data.envelope);
    const envelope = data.envelope,
      details = binding.binding as DshARecord;
    if (
      (envelope.thread as DshARecord).sourceBindingId !== data.bindingId ||
      dshAJson(details.authScope) !== dshAJson(envelope.authScope)
    )
      aFail("DSH_A_SCOPE_MISMATCH");
    const observation = dshAObservation(envelope),
      objectId = dshSourceObjectIdentity(observation),
      old = readData("dsh_a_object_heads", "object_id", objectId),
      state = old?.state ?? { current: null, freeze: null },
      reduced = reduceDshSourceObjectHead(state, observation, data.comparison),
      inputKey = dshAInputKey(envelope),
      inputId = "dsh-input:" + inputKey,
      existing = readData("dsh_a_inbox", "input_id", inputId);
    const input = existing ?? { inputId, envelope };
    if (!existing)
      writeRow(
        "dsh_a_inbox",
        { input_id: inputId },
        {
          input_key: inputKey,
          binding_id: data.bindingId,
          object_id: objectId,
        },
        input,
      );
    const proof = dshAProof(envelope),
      proofHash = dshAHash(proof),
      version = envelope.provenanceVersion as number,
      prior = get(
        "SELECT data_json,proof_hash FROM dsh_a_input_proofs WHERE input_id=? AND proof_version=?",
        [inputId, version],
      );
    if (prior) {
      if (prior.proof_hash !== proofHash) aFail("DSH_A_PROOF_CONFLICT");
    } else
      writeRow(
        "dsh_a_input_proofs",
        { input_id: inputId, proof_version: version },
        { proof_hash: proofHash },
        proof,
      );
    if (!old || dshAJson(old.state) !== dshAJson(reduced.state))
      writeRow(
        "dsh_a_object_heads",
        { object_id: objectId },
        {
          binding_id: data.bindingId,
          revision: old ? aNumber(old.revision) + 1 : 1,
        },
        {
          objectId,
          revision: old ? aNumber(old.revision) + 1 : 1,
          state: reduced.state,
        },
        true,
      );
    return {
      ok: true,
      input,
      proof,
      objectId,
      objectHead: reduced.state,
      disposition: reduced.disposition,
      invalidatedRevision: reduced.invalidatedRevision,
    };
  }

  function capturedGithubRow(
    table: GithubSourceStorageRow["table"],
    row: DshARecord,
  ): GithubSourceStorageRow {
    const data = captureIpcData(
      aJsonParse(row.data_json as string),
    ) as DshARecord;
    let key: DshARecord, index: DshARecord;
    if (table === "dsh_a_source_scans") {
      key = { scan_id: row.scan_id };
      index = {
        binding_id: row.binding_id,
        binding_revision: row.binding_revision,
        read_set_id: row.read_set_id,
      };
    } else if (table === "dsh_a_source_reads") {
      key = { attempt_id: row.attempt_id };
      index = { scan_id: row.scan_id, plan_hash: row.plan_hash };
    } else if (table === "dsh_a_source_snapshots") {
      key = { snapshot_id: row.snapshot_id };
      index = {
        binding_id: row.binding_id,
        read_attempt_id: row.read_attempt_id,
        entry_index: row.entry_index,
        role: row.role,
        content_hash: row.content_hash,
      };
    } else if (table === "dsh_a_source_read_sets") {
      key = { read_set_id: row.read_set_id };
      index = { scan_id: row.scan_id, binding_id: row.binding_id };
    } else {
      key = { binding_id: row.binding_id };
      index = {
        revision: row.revision,
        scan_id: row.scan_id,
        read_set_id: row.read_set_id,
      };
    }
    const value = {
      table,
      key,
      index,
      data,
      json: row.data_json as string,
      hash: row.body_hash as string,
      bytes: row.logical_bytes as number,
    };
    readGithubSourceRow(table, value);
    return value;
  }

  function sourceCheckpoint(row: DshARecord) {
    const checkpoint = capturedGithubRow(
      "dsh_a_source_content_checkpoints",
      row,
    );
    if (
      !aInteger(checkpoint.data.revision) ||
      checkpoint.data.revision !== aNumber(checkpoint.data.expectedRevision) + 1
    )
      aFail("DSH_A_SOURCE_CHECKPOINT_CONFLICT");
    const scanRow = get("SELECT * FROM dsh_a_source_scans WHERE scan_id=?", [
        row.scan_id,
      ]),
      setRow = get("SELECT * FROM dsh_a_source_read_sets WHERE read_set_id=?", [
        row.read_set_id,
      ]);
    if (!scanRow || !setRow) aFail("DSH_A_SOURCE_CHECKPOINT_CONFLICT");
    const scan = capturedGithubRow("dsh_a_source_scans", scanRow),
      readSet = capturedGithubRow("dsh_a_source_read_sets", setRow),
      reads: GithubSourceStorageRow[] = [],
      snapshots: GithubSourceStorageRow[] = [];
    const actualReads = all(
      "SELECT * FROM dsh_a_source_reads WHERE scan_id=? ORDER BY rowid",
      [row.scan_id],
    );
    for (let i = 0; i < actualReads.length; i++)
      aPush(reads, capturedGithubRow("dsh_a_source_reads", actualReads[i]!));
    const actualSnapshots = all(
      "SELECT s.* FROM dsh_a_source_snapshots s JOIN dsh_a_source_reads r ON r.attempt_id=s.read_attempt_id WHERE r.scan_id=? ORDER BY s.rowid",
      [row.scan_id],
    );
    for (let i = 0; i < actualSnapshots.length; i++)
      aPush(
        snapshots,
        capturedGithubRow("dsh_a_source_snapshots", actualSnapshots[i]!),
      );
    const full = validateGithubSourceRelations({
      scan,
      reads,
      snapshots,
      readSet,
      checkpoint,
      imports: [],
      observations: [],
    });
    if (
      full.bindingId !== row.binding_id ||
      full.scanId !== row.scan_id ||
      readSet.data.pagination !== "complete"
    )
      aFail("DSH_A_SOURCE_CHECKPOINT_CONFLICT");
    return {
      ...checkpoint.data,
      sourceSnapshotAt: full.completedAt,
      pagination: readSet.data.pagination,
    };
  }

  function userDomain(
    user: ReturnType<typeof readOriginalMainDshControl> | undefined,
    context: unknown,
  ) {
    if (!user) aFail("DSH_A_USER_AUTHORITY_REQUIRED");
    const realm = (context as { bootstrapAuthority: unknown })
      .bootstrapAuthority;
    const qualification = invokeSource(
      readOriginalMainDshBootstrapAuthority,
      undefined,
      [realm, owner, source],
    ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
    extendGuard(() => {
      invokeSource(qualification.assertCurrent, undefined, [], true);
      invokeSource(user.assertLocal, undefined, [], true);
      invokeSource(qualification.assertLocal, undefined, [], true);
      local();
    });
    checkGuard();
    const floor = get("SELECT store_id FROM dsh_a_profile WHERE singleton=1")!;
    const scopeId = dshAHash([
      "dsh-a-domain-v1",
      floor.store_id,
      user.storageScope,
    ]);
    const row = get("SELECT * FROM dsh_a_domains WHERE scope_id=?", [scopeId]);
    if (
      !row ||
      row.principal_id !== user.principalId ||
      row.profile_id !== user.storageScope.profileId ||
      row.workspace_id !== user.storageScope.workspaceId
    )
      aFail("DSH_A_DOMAIN_REQUIRED");
    const domain = captureIpcData(
      aJsonParse(row.data_json as string),
    ) as DshARecord;
    if (
      row.body_hash !==
      dshAHash(["dsh-a-authority-row-v1", "dsh_a_domains", domain])
    )
      aFail("DSH_A_DOMAIN_CONFLICT");
    return { row, domain, scopeId, scope: user.storageScope };
  }

  return {
    requireProfile, readData, writeRow, recordBindingRevision, importInput, capturedGithubRow,
    sourceCheckpoint, userDomain,
  };
}

export type AdmissionRecords = ReturnType<typeof createAdmissionRecords>;
