import { readOriginalMainDshBootstrapAuthority } from '../main-dsh-bootstrap-authority.js';
import { DSH_A_AUTHORITY_PROFILE } from '../../../src/runtime/multi-agent/dsh-admission-authority-data.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import {
  dshAJson, dshAHash, dshAFields, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aApply, aFreeze, aJsonParse, aPush, aInteger, aWS, aFreezeData, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'ownerBinding' | 'pending' | 'commandClaims'
  | 'warmCommandAuthorities' | 'currentRevision' | 'checkGuard' | 'extendGuard' | 'wake'
  | 'pureLocal' | 'local' | 'invokeSource' | 'get' | 'all' | 'requireProfile' | 'writeRow'
  | 'authorityWrite' | 'body'
>;

export function createCommandActions({
  owner, source, ownerBinding, pending, commandClaims, warmCommandAuthorities, currentRevision,
  checkGuard, extendGuard, wake, pureLocal, local, invokeSource, get, all, requireProfile,
  writeRow, authorityWrite, body,
}: Dependencies) {
  return {
    claimCommand(frame: object, context: unknown) {
      const root = {};
      pending.add(root);
      try {
        let preflightWarm: (typeof warmCommandAuthorities)[number] | undefined;
        body(
          frame,
          "claim_command",
          context,
          (data) => {
            dshAFields(data, ["commandId", "expectedDeliveryRevision"]);
            for (let i = 0; i < warmCommandAuthorities.length; i++)
              if (warmCommandAuthorities[i]!.commandId === data.commandId)
                preflightWarm = warmCommandAuthorities[i];
            return { ok: true };
          },
          "snapshot",
        );
        preflightWarm?.reserved();
        let accepted: DshARecord | undefined;
        const result = body(frame, "claim_command", context, (data) => {
          requireProfile();
          dshAFields(data, ["commandId", "expectedDeliveryRevision"]);
          if (
            typeof data.commandId !== "string" ||
            !data.commandId ||
            data.commandId.length > 256 ||
            !aInteger(data.expectedDeliveryRevision) ||
            aNumber(data.expectedDeliveryRevision) < 1
          )
            aFail("DSH_A_COMMAND_CLAIM_INVALID");
          if (!ownerBinding) aFail("DSH_A_OWNER_BINDING_REQUIRED");
          const qualification = invokeSource(
            readOriginalMainDshBootstrapAuthority,
            undefined,
            [source, owner, source],
          ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
          invokeSource(qualification.assertCurrent, undefined, [], true);
          invokeSource(qualification.assertLocal, undefined, [], true);
          const row = get(
            "SELECT * FROM dsh_a_command_outbox WHERE command_id=?",
            [data.commandId],
          );
          if (!row) {
            const targetRows = all(
              "SELECT * FROM dsh_a_control_targets WHERE operation_id=?",
              [data.commandId],
            );
            let targetRow: DshARecord | undefined;
            for (let i = 0; i < targetRows.length; i++) {
              const ownerRow = get(
                "SELECT owner_kind FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",
                [targetRows[i]!.scope_id, targetRows[i]!.owner_domain],
              );
              if (ownerRow?.owner_kind === "work") {
                if (targetRow) aFail("DSH_A_OWNER_DOMAIN_CONFLICT");
                targetRow = targetRows[i];
              }
            }
            if (!targetRow) aFail("DSH_A_COMMAND_NOT_FOUND");
            const target = captureIpcData(
              aJsonParse(targetRow.data_json as string),
            ) as DshARecord;
            if (
              targetRow.body_hash !==
              dshAHash([
                "dsh-a-authority-row-v1",
                "dsh_a_control_targets",
                target,
              ])
            )
              aFail("DSH_A_CONTROL_CONFLICT");
            const currentHead = get(
              "SELECT data_json FROM dsh_a_control_heads WHERE scope_id=? AND control_id=?",
              [targetRow.scope_id, target.controlId],
            );
            if (!currentHead) aFail("DSH_A_CONTROL_CONFLICT");
            const head = captureIpcData(
              aJsonParse(currentHead.data_json as string),
            ) as DshARecord;
            if (
              head.operationId !== data.commandId ||
              head.epoch !== target.epoch ||
              dshAHash(head.value) !== target.canonicalHash
            )
              aFail("DSH_A_CONTROL_SUPERSEDED");
            const delivery = get(
              "SELECT * FROM dsh_a_control_delivery_heads WHERE scope_id=? AND operation_id=? AND owner_domain=?",
              [targetRow.scope_id, data.commandId, targetRow.owner_domain],
            );
            if (
              !delivery ||
              delivery.revision !== data.expectedDeliveryRevision ||
              delivery.delivery_state !== "pending"
            )
              aFail("DSH_A_COMMAND_CLAIM_CONFLICT");
            const previous = captureIpcData(
                aJsonParse(delivery.data_json as string),
              ) as DshARecord,
              revision = aNumber(delivery.revision) + 1,
              fencingToken = aNumber(delivery.fencing_token) + 1;
            const next = {
              ...previous,
              revision,
              fencingToken,
              state: "leased",
            };
            authorityWrite(
              "dsh_a_control_delivery_heads",
              {
                scope_id: targetRow.scope_id,
                operation_id: data.commandId,
                owner_domain: targetRow.owner_domain,
              },
              {
                revision,
                fencing_token: fencingToken,
                delivery_state: "leased",
              },
              next,
              true,
            );
            accepted = {
              original: { command: target.command },
              operation: "apply_dsh_control",
              commandId: data.commandId,
              operationKey: data.commandId,
              scope: (target.command as DshARecord).scope,
              target: targetRow.owner_domain,
              revision,
              fencingToken,
              scopeId: targetRow.scope_id,
            };
            return { ok: true };
          }
          const original = captureIpcData(
            aJsonParse(row.data_json as string),
          ) as DshARecord;
          if (
            row.body_hash !==
            dshAHash([
              "dsh-a-authority-row-v1",
              "dsh_a_command_outbox",
              original,
            ])
          )
            aFail("DSH_A_COMMAND_CONFLICT");
          const domainRow = get(
            "SELECT * FROM dsh_a_domains WHERE scope_id=?",
            [row.scope_id],
          );
          if (!domainRow) aFail("DSH_A_DOMAIN_REQUIRED");
          const domain = captureIpcData(
            aJsonParse(domainRow.data_json as string),
          ) as DshARecord;
          if (row.command_class === "generating" && domain.state !== "active")
            aFail("DSH_A_AUTHORITY_NOT_ACTIVE");
          const delivery = get(
            "SELECT * FROM dsh_a_delivery_heads WHERE scope_id=? AND command_id=?",
            [row.scope_id, data.commandId],
          );
          if (
            !delivery ||
            delivery.revision !== data.expectedDeliveryRevision ||
            delivery.delivery_state !== "pending"
          )
            aFail("DSH_A_COMMAND_CLAIM_CONFLICT");
          const storedDelivery = captureIpcData(
            aJsonParse(delivery.data_json as string),
          ) as DshARecord;
          if (
            delivery.body_hash !==
            dshAHash([
              "dsh-a-authority-row-v1",
              "dsh_a_delivery_heads",
              storedDelivery,
            ])
          )
            aFail("DSH_A_DELIVERY_CONFLICT");
          let warm: (typeof warmCommandAuthorities)[number] | undefined;
          for (let i = 0; i < warmCommandAuthorities.length; i++)
            if (warmCommandAuthorities[i]!.commandId === data.commandId)
              warm = warmCommandAuthorities[i];
          if (row.command_class === "generating" && !warm)
            aFail("DSH_A_COMMAND_AUTHORITY_REQUIRED");
          warm?.local();
          const revision = aNumber(delivery.revision) + 1,
            fencingToken = aNumber(delivery.fencing_token) + 1;
          const next = {
            ...storedDelivery,
            revision,
            fencingToken,
            state: "leased",
          };
          authorityWrite(
            "dsh_a_delivery_heads",
            { scope_id: row.scope_id, command_id: data.commandId },
            { revision, fencing_token: fencingToken, delivery_state: "leased" },
            next,
            true,
          );
          accepted = {
            original,
            scope: domain.storageScope,
            target: row.target_domain,
            revision,
            fencingToken,
            scopeId: row.scope_id,
          };
          return { ok: true };
        }) as DshARecord;
        if (!result.ok || !accepted) aFail("DSH_A_COMMAND_CLAIM_CONFLICT");
        const snapshot = accepted,
          original = snapshot.original as DshARecord,
          command = original.command as DshARecord;
        let warm: (typeof warmCommandAuthorities)[number] | undefined;
        for (let i = 0; i < warmCommandAuthorities.length; i++)
          if (warmCommandAuthorities[i]!.commandId === command.commandId)
            warm = warmCommandAuthorities[i];
        const version = currentRevision();
        const assertLocal = () => {
          pureLocal();
          if (currentRevision() !== version) aFail("DSH_A_COMMAND_STALE");
        };
        const assertCurrent = () => {
          assertLocal();
          warm?.current();
          assertLocal();
        };
        const view = aFreeze({
          commandId: (snapshot.commandId ?? command.commandId) as string,
          operationKey: (snapshot.operationKey ??
            command.operationKey) as string,
          operation:
            snapshot.operation === "apply_dsh_control"
              ? ("apply_dsh_control" as const)
              : command.action === "prepare_draft"
                ? ("prepare_dsh_slot" as const)
                : ("apply_dsh_command" as const),
          command: aFreezeData(command),
          scope: aFreezeData(snapshot.scope) as {
            profileId: string;
            workspaceId: string;
          },
          expectedOwnerDomainId: snapshot.target as string,
          budgetReservation: warm
            ? aFreeze({
                receipt: warm.receipt,
                reserveProof: warm.reserveProof,
              })
            : null,
          assertCurrent,
          assertLocal,
        });
        const claim = aFreeze(Object.create(null));
        aApply(aWS, commandClaims, [claim, { realm: source, view }]);
        return claim;
      } finally {
        pending.delete(root);
        wake();
      }
    },
    enrollAuthority(frame: object, context: unknown) {
      return body(frame, "enroll_authority", context, (data, user) => {
        requireProfile();
        dshAFields(data, [
          "schemaVersion",
          "expectedDomainRevision",
          "ownerDomainIds",
        ]);
        if (
          data.schemaVersion !== 1 ||
          !aInteger(data.expectedDomainRevision) ||
          aNumber(data.expectedDomainRevision) < 0 ||
          !Array.isArray(data.ownerDomainIds) ||
          data.ownerDomainIds.length > 128 ||
          !user
        )
          aFail("DSH_A_ENROLLMENT_INVALID");
        const names: string[] = [];
        for (let i = 0; i < data.ownerDomainIds.length; i++) {
          const value = data.ownerDomainIds[i];
          if (typeof value !== "string" || !value || value.length > 256)
            aFail("DSH_A_ENROLLMENT_INVALID");
          for (let j = 0; j < names.length; j++)
            if (names[j] === value) aFail("DSH_A_ENROLLMENT_INVALID");
          aPush(names, value);
        }
        const ctx = context as { bootstrapAuthority: unknown };
        const qualification = invokeSource(
          readOriginalMainDshBootstrapAuthority,
          undefined,
          [ctx.bootstrapAuthority, owner, source],
        ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
        extendGuard(() => {
          invokeSource(qualification.assertCurrent, undefined, [], true);
          invokeSource(user.assertLocal, undefined, [], true);
          invokeSource(qualification.assertLocal, undefined, [], true);
          local();
        });
        checkGuard();
        const floor = get(
          "SELECT store_id FROM dsh_a_profile WHERE singleton=1",
        )!;
        const scopeId = dshAHash([
          "dsh-a-domain-v1",
          floor.store_id,
          user.storageScope,
        ]);
        const authorityId = dshAHash([
          "dsh-a-authority-v1",
          floor.store_id,
          user.storageScope,
        ]);
        const previous = get("SELECT * FROM dsh_a_domains WHERE scope_id=?", [
          scopeId,
        ]);
        if (
          aNumber(data.expectedDomainRevision) !==
          (previous ? aNumber(previous.revision) : 0)
        )
          aFail("DSH_A_DOMAIN_CAS_CONFLICT");
        if (
          previous &&
          (previous.profile_id !== user.storageScope.profileId ||
            previous.workspace_id !== user.storageScope.workspaceId ||
            previous.principal_id !== user.principalId ||
            previous.authority_id !== authorityId)
        )
          aFail("DSH_A_DOMAIN_IDENTITY_CONFLICT");
        const revision = previous ? aNumber(previous.revision) + 1 : 1;
        const epoch = previous ? aNumber(previous.authority_epoch) + 1 : 1;
        if (!aInteger(revision) || !aInteger(epoch))
          aFail("DSH_A_DOMAIN_CAS_CONFLICT");
        const enrolled = {
          schemaVersion: 1,
          scopeId,
          storageScope: user.storageScope,
          principalId: user.principalId,
          authorityId,
          authorityEpoch: epoch,
          revision,
          state: "pending_baseline",
          ownerDomainIds: names,
          enrollmentRef: user.bodyHash,
          budget:
            previous && previous.budget_owner_id !== null
              ? {
                  ownerId: previous.budget_owner_id,
                  accountId: previous.budget_account_id,
                  unitProfile: previous.budget_unit_profile,
                }
              : null,
        };
        invokeSource(qualification.assertCurrent, undefined, [], true);
        invokeSource(qualification.assertLocal, undefined, [], true);
        writeRow(
          "dsh_a_domains",
          { scope_id: scopeId },
          {
            profile_id: user.storageScope.profileId,
            workspace_id: user.storageScope.workspaceId,
            principal_id: user.principalId,
            budget_owner_id: previous?.budget_owner_id ?? null,
            budget_account_id: previous?.budget_account_id ?? null,
            budget_unit_profile: previous?.budget_unit_profile ?? null,
            authority_id: authorityId,
            authority_epoch: epoch,
            revision,
            state: "pending_baseline",
            body_hash: dshAHash([
              "dsh-a-authority-row-v1",
              "dsh_a_domains",
              enrolled,
            ]),
          },
          enrolled,
          Boolean(previous),
        );
        // These are this original A connection's actual control owners, not
        // claimed external B domains. The B work owner is registered separately.
        for (const kind of ["egress_gate", "active_pointer"] as const) {
          const domainId =
            "dsh-a-" +
            kind +
            ":" +
            dshAHash([
              "dsh-a-local-owner-domain-v1",
              floor.store_id,
              user.storageScope,
              kind,
            ]);
          const registrationRef =
            "dsh-a-local-owner-registration:" +
            dshAHash([
              "dsh-a-local-owner-registration-v1",
              floor.store_id,
              user.storageScope,
              kind,
            ]);
          const localOwner = {
            schemaVersion: 1,
            scopeId,
            domainId,
            kind,
            registrationRef,
            storeId: floor.store_id,
            storageScope: user.storageScope,
            writerProfile: DSH_A_AUTHORITY_PROFILE,
            writerSchemaVersion: 6,
          };
          const oldOwner = get(
            "SELECT data_json FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",
            [scopeId, domainId],
          );
          if (oldOwner) {
            if (oldOwner.data_json !== dshAJson(localOwner))
              aFail("DSH_A_OWNER_DOMAIN_CONFLICT");
          } else
            authorityWrite(
              "dsh_a_owner_domains",
              { scope_id: scopeId, owner_domain: domainId },
              { owner_kind: kind, registration_ref: registrationRef },
              localOwner,
            );
        }
        return { ok: true, enrollment: enrolled, qualified: false };
      });
    },
  };
}
