import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshAJson, dshAHash, type DshARecord } from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aFreeze, aJsonParse, aPush, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'warmCommandAuthorities' | 'checkGuard' | 'get' | 'all' | 'requireProfile'
  | 'sourceCheckpoint' | 'authorityBody' | 'body'
>;

export function createDesktopViews({
  warmCommandAuthorities, checkGuard, get, all, requireProfile, sourceCheckpoint, authorityBody,
  body,
}: Dependencies) {
  return {
    readDesktopState(realm: unknown, scope: unknown) {
      return body(
        scope as object,
        "read_domain",
        { requestSource: "scheduler", bootstrapAuthority: realm },
        (data) => {
          requireProfile();
          const storageScope = data as {
            profileId: string;
            workspaceId: string;
          };
          const floor = get(
            "SELECT store_id FROM dsh_a_profile WHERE singleton=1",
          )!;
          const scopeId = dshAHash([
            "dsh-a-domain-v1",
            floor.store_id,
            storageScope,
          ]);
          const domainRow = get(
            "SELECT * FROM dsh_a_domains WHERE scope_id=?",
            [scopeId],
          );
          const decode = (table: string, row: DshARecord) => {
            return authorityBody(
              table as Parameters<typeof authorityBody>[0],
              row,
            );
          };
          const domain = domainRow ? decode("dsh_a_domains", domainRow) : null;
          const sourceSetups: DshARecord[] = [],
            sourceConfigurations: DshARecord[] = [],
            modes: DshARecord[] = [],
            scopePolicies: DshARecord[] = [],
            sourceCheckpoints: DshARecord[] = [];
          if (domain) {
            const setups = all(
              "SELECT * FROM dsh_a_source_setups WHERE scope_id=? ORDER BY setup_id",
              [scopeId],
            );
            for (let i = 0; i < setups.length; i++)
              aPush(sourceSetups, decode("dsh_a_source_setups", setups[i]!));
            const configs = all(
              "SELECT c.* FROM dsh_a_source_configurations c JOIN dsh_a_source_configuration_heads h ON h.binding_id=c.binding_id AND h.revision=c.revision WHERE c.scope_id=? ORDER BY c.binding_id",
              [scopeId],
            );
            for (let i = 0; i < configs.length; i++)
              aPush(
                sourceConfigurations,
                decode("dsh_a_source_configurations", configs[i]!),
              );
            const controls = all(
              "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND record_kind='policy' AND axis_or_leaf='mode' ORDER BY scope_key",
              [scopeId],
            );
            for (let i = 0; i < controls.length; i++) {
              const head = decode("dsh_a_control_heads", controls[i]!),
                targets = all(
                  "SELECT owner_domain FROM dsh_a_control_targets WHERE scope_id=? AND operation_id=?",
                  [scopeId, head.operationId],
                );
              let effective = targets.length > 0;
              for (let j = 0; j < targets.length; j++)
                if (
                  !get(
                    "SELECT receipt_id FROM dsh_a_control_domain_receipts WHERE scope_id=? AND operation_id=? AND owner_domain=?",
                    [scopeId, head.operationId, targets[j]!.owner_domain],
                  )
                )
                  effective = false;
              aPush(modes, {
                ...head,
                status: effective
                  ? "effective"
                  : "accepted_pending_owner_fence",
              });
            }
          }
          if (domain) {
            const rows = all(
              "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND record_kind='policy' AND axis_or_leaf!='mode' ORDER BY scope_key,axis_or_leaf",
              [scopeId],
            );
            for (let i = 0; i < rows.length; i++) {
              const head = decode("dsh_a_control_heads", rows[i]!),
                targets = all(
                  "SELECT owner_domain FROM dsh_a_control_targets WHERE scope_id=? AND operation_id=?",
                  [scopeId, head.operationId],
                );
              let effective = targets.length > 0;
              for (let j = 0; j < targets.length; j++)
                if (
                  !get(
                    "SELECT receipt_id FROM dsh_a_control_domain_receipts WHERE scope_id=? AND operation_id=? AND owner_domain=?",
                    [scopeId, head.operationId, targets[j]!.owner_domain],
                  )
                )
                  effective = false;
              aPush(scopePolicies, {
                ...head,
                status: effective
                  ? "effective"
                  : "accepted_pending_owner_fence",
              });
            }
          }
          if (domain) {
            const checkpoints = all(
              "SELECT p.* FROM dsh_a_source_content_checkpoints p JOIN dsh_a_source_configuration_heads h ON h.binding_id=p.binding_id JOIN dsh_a_source_configurations c ON c.binding_id=h.binding_id AND c.revision=h.revision WHERE c.scope_id=?",
              [scopeId],
            );
            for (let i = 0; i < checkpoints.length; i++)
              aPush(sourceCheckpoints, sourceCheckpoint(checkpoints[i]!));
          }
          const ownerDomains: DshARecord[] = [],
            publishedMandates: DshARecord[] = [],
            egressPolicies: DshARecord[] = [];
          if (domain) {
            const owners = all(
              "SELECT * FROM dsh_a_owner_domains WHERE scope_id=? ORDER BY owner_domain",
              [scopeId],
            );
            for (let i = 0; i < owners.length; i++)
              aPush(
                ownerDomains,
                authorityBody("dsh_a_owner_domains", owners[i]!),
              );
            const docs = all(
              "SELECT m.*,h.revision head_revision FROM dsh_a_mandates m JOIN dsh_a_mandate_heads h ON h.scope_id=m.scope_id AND h.mandate_id=m.mandate_id AND h.mandate_revision=m.mandate_revision WHERE m.scope_id=? ORDER BY m.mandate_id",
              [scopeId],
            );
            for (let i = 0; i < docs.length; i++) {
              const value = authorityBody("dsh_a_mandates", docs[i]!);
              aPush(publishedMandates, {
                projection: value.projection,
                headRevision: docs[i]!.head_revision,
              });
            }
          }
          if (domain) {
            const rows = all(
              "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND record_kind='leaf' AND axis_or_leaf='egress' ORDER BY control_id",
              [scopeId],
            );
            for (let i = 0; i < rows.length; i++)
              aPush(egressPolicies, decode("dsh_a_control_heads", rows[i]!));
          }
          const pendingOwnerCommands: DshARecord[] = [];
          if (domain) {
            const deliveries = all(
              "SELECT d.* FROM dsh_a_control_delivery_heads d WHERE d.scope_id=? AND d.delivery_state IN ('pending','leased','unknown') ORDER BY d.operation_id,d.owner_domain",
              [scopeId],
            );
            for (let i = 0; i < deliveries.length; i++) {
              const row = deliveries[i]!,
                delivery = decode("dsh_a_control_delivery_heads", row);
              if (
                delivery.revision !== row.revision ||
                delivery.operationId !== row.operation_id ||
                delivery.ownerDomain !== row.owner_domain ||
                delivery.state !== row.delivery_state
              )
                aFail("DSH_A_GRAPH_CONFLICT");
              aPush(pendingOwnerCommands, {
                commandId: row.operation_id,
                ownerDomain: row.owner_domain,
                deliveryRevision: row.revision,
                operation: "apply_dsh_control",
                state:
                  row.delivery_state === "unknown"
                    ? "delivery_unknown"
                    : row.delivery_state,
                reconcileOnly: row.delivery_state !== "pending",
              });
            }
            const commands = all(
              "SELECT o.*,d.revision delivery_revision,d.delivery_state FROM dsh_a_command_outbox o JOIN dsh_a_delivery_heads d ON d.scope_id=o.scope_id AND d.command_id=o.command_id WHERE o.scope_id=? AND d.delivery_state IN ('pending','leased','unknown') ORDER BY o.command_id",
              [scopeId],
            );
            for (let i = 0; i < commands.length; i++) {
              const row = commands[i]!,
                outbox = decode("dsh_a_command_outbox", row),
                command = outbox.command as DshARecord;
              let warm = false;
              for (let j = 0; j < warmCommandAuthorities.length; j++)
                if (warmCommandAuthorities[j]!.commandId === row.command_id)
                  warm = true;
              aPush(pendingOwnerCommands, {
                commandId: row.command_id,
                ownerDomain: row.target_domain,
                deliveryRevision: row.delivery_revision,
                operation:
                  command.action === "prepare_draft"
                    ? "prepare_dsh_slot"
                    : "apply_dsh_command",
                state:
                  row.delivery_state === "unknown"
                    ? "delivery_unknown"
                    : row.delivery_state,
                reconcileOnly: row.delivery_state !== "pending" || !warm,
              });
            }
          }
          checkGuard();
          return {
            schemaVersion: 1,
            storageScope,
            authority: domain,
            sourceSetups,
            sourceConfigurations,
            modes,
            scopePolicies,
            sourceCheckpoints,
            pendingOwnerCommands,
            authorizations: { ownerDomains, publishedMandates, egressPolicies },
            pendingBaseline: domain?.state === "pending_baseline",
            executionQualified: false,
          };
        },
        "snapshot",
      );
    },
    readDomainMetadata(realm: unknown, scope: unknown) {
      return body(
        scope as object,
        "read_domain",
        { requestSource: "scheduler", bootstrapAuthority: realm },
        (data) => {
          requireProfile();
          const storageScope = data as {
            profileId: string;
            workspaceId: string;
          };
          const floor = get(
            "SELECT store_id FROM dsh_a_profile WHERE singleton=1",
          )!;
          const scopeId = dshAHash([
            "dsh-a-domain-v1",
            floor.store_id,
            storageScope,
          ]);
          const row = get("SELECT * FROM dsh_a_domains WHERE scope_id=?", [
            scopeId,
          ]);
          if (!row) aFail("DSH_A_DOMAIN_REQUIRED");
          const domain = captureIpcData(
            aJsonParse(row.data_json as string),
          ) as DshARecord;
          if (
            row.profile_id !== storageScope.profileId ||
            row.workspace_id !== storageScope.workspaceId ||
            domain.scopeId !== scopeId ||
            dshAJson(domain.storageScope) !== dshAJson(storageScope) ||
            domain.principalId !== row.principal_id ||
            domain.authorityId !== row.authority_id ||
            domain.authorityEpoch !== row.authority_epoch ||
            domain.revision !== row.revision ||
            domain.state !== row.state ||
            row.body_hash !==
              dshAHash(["dsh-a-authority-row-v1", "dsh_a_domains", domain])
          )
            aFail("DSH_A_DOMAIN_CONFLICT");
          return aFreeze({
            schemaVersion: 1,
            kind: "main_dsh_domain_metadata",
            storageScope: aFreeze(storageScope),
            principalId: domain.principalId as string,
            authorityId: domain.authorityId as string,
            authorityEpoch: domain.authorityEpoch as number,
            revision: domain.revision as number,
            state: domain.state as string,
            budgetAuthorityHash: dshAHash([
              "dsh-a-budget-authority-v1",
              {
                storageScope,
                principalId: domain.principalId,
                authorityId: domain.authorityId,
                authorityEpoch: domain.authorityEpoch,
              },
            ]),
            budget: domain.budget,
          });
        },
        "snapshot",
      );
    },
  };
}
