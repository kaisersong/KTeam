import {
  DSH_A_AUTHORITY_PROFILE, DSH_A_AUTHORITY_DIGEST, DSH_A_AUTHORITY_DDL,
  DSH_A_AUTHORITY_TEMPLATE_HASH, DSH_A_AUTHORITY_SQL_HASH, DSH_A_OLD_GUARDS,
  assertDshProfileAncestry, dshProfileAncestryHash,
} from '../../../src/runtime/multi-agent/dsh-admission-authority-data.js';
import { randomUUID } from 'node:crypto';
import { readCapturedGroupsSchema } from '../../../src/runtime/verification/groups-source-schema.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshSourceObjectIdentity } from '../dsh-source-object-head.js';
import {
  validateDshAStoredBody, DSH_A_DDL, DSH_A_PROFILE, DSH_A_DIGEST, DSH_A_FUNCTION, dshAJson,
  dshAHash, dshAFields, dshABinding, dshASourceKey, dshAObservation, dshAFail,
  type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aJsonParse, aLower, aInteger, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'checkGuard' | 'get' | 'all' | 'run' | 'exec' | 'requireProfile' | 'readData'
  | 'writeRow' | 'recordBindingRevision' | 'importInput' | 'body'
>;

export function createAdmissionSetup({
  checkGuard, get, all, run, exec, requireProfile, readData, writeRow, recordBindingRevision,
  importInput, body,
}: Dependencies) {
  return {
    upgradeAdmission(frame: object, context: unknown) {
      dshAFields(context, ["requestSource"]);
      if (context.requestSource !== "user") aFail("DSH_A_SOURCE_REQUIRED");
      return body(frame, "migrate_admission", context, (data) => {
        dshAFields(data, ["schemaVersion", "expectedProfileDigest"]);
        requireProfile();
        const previous = get("SELECT * FROM dsh_a_profile WHERE singleton=1")!;
        if (
          data.schemaVersion !== 1 ||
          data.expectedProfileDigest !== DSH_A_DIGEST
        )
          aFail("DSH_A_MIGRATION_CONFLICT");
        if (get("PRAGMA user_version")?.user_version === 6)
          return { ok: true, profile: DSH_A_AUTHORITY_PROFILE };
        const originalBindings = all(
          "SELECT binding_id,source_key,revision,data_json FROM dsh_a_source_bindings ORDER BY binding_id",
        );
        for (let i = 0; i < DSH_A_OLD_GUARDS.length; i++)
          exec("DROP TRIGGER " + DSH_A_OLD_GUARDS[i]);
        // Original private migration only. Both floor swap and complete new DDL
        // remain in this one Native transaction; failure cannot publish half6.
        if (
          aNumber(
            run(
              "UPDATE dsh_a_profile SET profile=?,digest=? WHERE singleton=1 AND profile=? AND digest=?",
              [
                DSH_A_AUTHORITY_PROFILE,
                DSH_A_AUTHORITY_DIGEST,
                DSH_A_PROFILE,
                DSH_A_DIGEST,
              ],
            ).changes,
          ) !== 1
        )
          aFail("DSH_A_MIGRATION_CONFLICT");
        exec(DSH_A_AUTHORITY_DDL);
        exec("PRAGMA user_version=6");
        for (let i = 0; i < originalBindings.length; i++) {
          const row = originalBindings[i]!,
            original = captureIpcData(
              aJsonParse(row.data_json as string),
            ) as DshARecord;
          const ancestry = {
            schemaVersion: 1,
            bindingId: row.binding_id,
            bindingRevision: row.revision,
            sourceKey: row.source_key,
            binding: original.binding,
          };
          writeRow(
            "dsh_a_source_binding_revisions",
            { binding_id: row.binding_id, binding_revision: row.revision },
            {
              source_key: row.source_key,
              body_hash: dshAHash([
                "dsh-a-authority-row-v1",
                "dsh_a_source_binding_revisions",
                ancestry,
              ]),
            },
            ancestry,
          );
        }
        const migrationId = dshAHash([
          "dsh-a-profile-migration-v1",
          previous.store_id,
          DSH_A_DIGEST,
          DSH_A_AUTHORITY_DIGEST,
        ]);
        const ancestry = {
          schemaVersion: 1,
          migrationId,
          storeId: previous.store_id,
          fromVersion: 5,
          fromProfile: DSH_A_PROFILE,
          fromDigest: DSH_A_DIGEST,
          toVersion: 6,
          toProfile: DSH_A_AUTHORITY_PROFILE,
          toDigest: DSH_A_AUTHORITY_DIGEST,
          templateSqlHash: DSH_A_AUTHORITY_TEMPLATE_HASH,
          expandedSqlHash: DSH_A_AUTHORITY_SQL_HASH,
        };
        assertDshProfileAncestry(ancestry);
        writeRow(
          "dsh_a_profile_migrations",
          { migration_id: migrationId },
          {
            store_id: previous.store_id,
            from_version: 5,
            from_profile: DSH_A_PROFILE,
            from_digest: DSH_A_DIGEST,
            to_version: 6,
            to_profile: DSH_A_AUTHORITY_PROFILE,
            to_digest: DSH_A_AUTHORITY_DIGEST,
            ddl_hash: DSH_A_AUTHORITY_SQL_HASH,
            body_hash: dshProfileAncestryHash(ancestry),
          },
          ancestry,
        );
        requireProfile();
        return { ok: true, profile: DSH_A_AUTHORITY_PROFILE };
      });
    },
    readEvaluationBasis(frame: object, context: unknown) {
      return body(
        frame,
        "read_basis",
        context,
        (data) => {
          requireProfile();
          dshAFields(data, [
            "schemaVersion",
            "bindingId",
            "inputId",
            "proofVersion",
            "mandateId",
          ]);
          if (
            data.schemaVersion !== 1 ||
            typeof data.bindingId !== "string" ||
            typeof data.inputId !== "string" ||
            typeof data.mandateId !== "string" ||
            !aInteger(data.proofVersion) ||
            aNumber(data.proofVersion) < 1
          )
            aFail("DSH_A_BASIS_INVALID");
          const input = readData("dsh_a_inbox", "input_id", data.inputId);
          if (!input) aFail("DSH_A_INPUT_NOT_FOUND");
          validateDshAStoredBody("dsh_a_inbox", input);
          const envelope = input.envelope as DshARecord;
          if (
            (envelope.thread as DshARecord).sourceBindingId !== data.bindingId
          )
            aFail("DSH_A_INPUT_NOT_FOUND");
          const proof = get(
            "SELECT proof_version,proof_hash,data_json FROM dsh_a_input_proofs WHERE input_id=? AND proof_version=?",
            [data.inputId, data.proofVersion],
          );
          if (!proof) aFail("DSH_A_PROOF_NOT_FOUND");
          const proofBody = captureIpcData(
            aJsonParse(proof.data_json as string),
          ) as DshARecord;
          validateDshAStoredBody("dsh_a_input_proofs", proofBody);
          if (
            proofBody.provenanceVersion !== proof.proof_version ||
            dshAHash(proofBody) !== proof.proof_hash
          )
            aFail("DSH_A_PROOF_CONFLICT");
          const objectId = dshSourceObjectIdentity(dshAObservation(envelope)),
            head = readData("dsh_a_object_heads", "object_id", objectId),
            binding = readData(
              "dsh_a_source_bindings",
              "binding_id",
              data.bindingId,
            );
          if (!head || !binding) aFail("DSH_A_BASIS_UNCONFIRMED");
          validateDshAStoredBody("dsh_a_object_heads", head);
          validateDshAStoredBody("dsh_a_source_bindings", binding);
          const auth = proofBody.authScope as DshARecord,
            originalAuth = envelope.authScope as DshARecord;
          if (dshAJson(auth) !== dshAJson(originalAuth))
            aFail("DSH_A_PROOF_SCOPE_UNCONFIRMED");
          checkGuard();
          return {
            ok: true,
            schemaVersion: 1,
            basis: {
              input,
              proof: {
                version: proof.proof_version,
                hash: proof.proof_hash,
                data: proofBody,
              },
              head,
              binding,
            },
            externalFacts: { state: "unknown", reason: "producer_unavailable" },
          };
        },
        "snapshot",
      );
    },
    initialize(frame: object, context: unknown) {
      return body(frame, "initialize", context, (data) => {
        dshAFields(data, ["schemaVersion"]);
        if (data.schemaVersion !== 1) dshAFail();
        const version = get("PRAGMA user_version")?.user_version;
        if (version === 5 || version === 6) {
          requireProfile();
          return {
            ok: true,
            profile: version === 6 ? DSH_A_AUTHORITY_PROFILE : DSH_A_PROFILE,
          };
        }
        if (version !== 4) aFail("DSH_A_PROFILE_REQUIRED");
        readCapturedGroupsSchema(
          all(
            "SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name",
          ) as unknown as Parameters<typeof readCapturedGroupsSchema>[0],
          4,
        );
        if (
          get(
            "SELECT name FROM sqlite_master WHERE name GLOB 'dsh_a_*' LIMIT 1",
          )
        )
          aFail("DSH_A_PROFILE_INTEGRITY");
        exec(DSH_A_DDL);
        const storeId = randomUUID();
        if (
          aNumber(
            run("INSERT INTO dsh_a_profile VALUES(1,?,?,?)", [
              DSH_A_PROFILE,
              DSH_A_DIGEST,
              storeId,
            ]).changes,
          ) !== 1
        )
          aFail("DSH_A_WRITESET_UNCONFIRMED");
        const tables = all(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        );
        const operations = ["INSERT", "UPDATE", "DELETE"];
        for (let i = 0; i < tables.length; i++)
          for (let j = 0; j < operations.length; j++) {
            const operation = operations[j]!,
              table = tables[i]!.name as string;
            exec(
              `CREATE TRIGGER dsh_a_guard_${table}_${aLower(operation)} BEFORE ${operation} ON ${table} BEGIN SELECT CASE WHEN ${DSH_A_FUNCTION}() IS NOT '${DSH_A_DIGEST}' THEN RAISE(ABORT,'dsh_a_writer_required') END;${table === "dsh_a_profile" ? "SELECT RAISE(ABORT,'dsh_a_profile_immutable');" : ""} END`,
            );
          }
        exec("PRAGMA user_version=5");
        requireProfile();
        return { ok: true, profile: DSH_A_PROFILE };
      });
    },
    establishSourceBinding(frame: object, context: unknown) {
      return body(frame, "bind_source", context, (data) => {
        requireProfile();
        dshABinding(data);
        const auth = data.authScope as DshARecord,
          key = dshASourceKey(data.provider, auth),
          existing = get(
            "SELECT data_json FROM dsh_a_source_bindings WHERE source_key=?",
            [key],
          );
        if (existing) {
          const row = aJsonParse(existing.data_json as string) as DshARecord;
          if (dshAJson(row.binding) !== dshAJson(data))
            aFail("DSH_A_REBIND_REQUIRES_FENCE");
          return { ok: true, binding: row };
        }
        const row = { binding: data, status: "active", revision: 1 };
        writeRow(
          "dsh_a_source_bindings",
          { binding_id: data.bindingId },
          { source_key: key, revision: 1 },
          row,
        );
        recordBindingRevision(row);
        return { ok: true, binding: row };
      });
    },
    importVerifiedInput(frame: object, context: unknown) {
      return body(frame, "import_input", context, (data) => importInput(data));
    },
    narrowSourceBinding(frame: object, context: unknown) {
      return body(frame, "narrow_source", context, (data) => {
        requireProfile();
        dshAFields(data, ["bindingId", "expectedRevision"]);
        const old = readData(
          "dsh_a_source_bindings",
          "binding_id",
          data.bindingId as string,
        );
        if (!old || old.revision !== data.expectedRevision)
          aFail("DSH_A_BINDING_CONFLICT");
        const next = {
          ...old,
          status: "locally_revoked",
          revision: aNumber(old.revision) + 1,
        };
        const key = dshASourceKey(
          (old.binding as DshARecord).provider,
          (old.binding as DshARecord).authScope as DshARecord,
        );
        writeRow(
          "dsh_a_source_bindings",
          { binding_id: data.bindingId },
          { source_key: key, revision: next.revision },
          next,
          true,
        );
        recordBindingRevision(next);
        return { ok: true, binding: next };
      });
    },
    readSourceInput(frame: object, context: unknown) {
      return body(
        frame,
        "read",
        context,
        (data) => {
          requireProfile();
          dshAFields(data, ["bindingId", "inputId"]);
          const input = readData(
            "dsh_a_inbox",
            "input_id",
            data.inputId as string,
          );
          if (
            !input ||
            (input.envelope as DshARecord).thread === undefined ||
            ((input.envelope as DshARecord).thread as DshARecord)
              .sourceBindingId !== data.bindingId
          )
            aFail("DSH_A_INPUT_NOT_FOUND");
          checkGuard();
          return captureIpcData({ ok: true, input });
        },
        false,
      );
    },
  };
}
