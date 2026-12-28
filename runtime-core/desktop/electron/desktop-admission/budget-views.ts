import { dshMandateIssuerEpoch } from '../../../src/runtime/multi-agent/dsh-admission-authority-data.js';
import { readOriginalMainDshBusinessSettlement } from '../main-dsh-business-source.js';
import { parseMandateProjection } from '../../../src/runtime/admission/parse.js';
import { readOriginalMainDshBootstrapAuthority } from '../main-dsh-bootstrap-authority.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import {
  dshAJson, dshAHash, dshAFields, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aFreeze, aJsonParse, aInteger, aFreezeData, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';
import type { DshUserBudgetAudience, DshBudgetObservationAudience } from './contracts.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'budgetBinding' | 'pending' | 'currentRevision' | 'wake' | 'pureLocal'
  | 'local' | 'invokeSource' | 'get' | 'requireProfile' | 'readData' | 'userDomain'
  | 'authorityBody' | 'budgetMandateEpoch' | 'body'
>;

export function createBudgetViews({
  owner, source, budgetBinding, pending, currentRevision, wake, pureLocal, local, invokeSource,
  get, requireProfile, readData, userDomain, authorityBody, budgetMandateEpoch, body,
}: Dependencies) {
  return {
    readBudgetSettlementAudience(
      realm: unknown,
      delivery: unknown,
      runtime: unknown,
      exactBudgetSource: unknown,
    ): DshBudgetObservationAudience {
      local();
      const root = {};
      pending.add(root);
      try {
        const settlement = invokeSource(
          readOriginalMainDshBusinessSettlement,
          undefined,
          [delivery, realm, owner, runtime, exactBudgetSource],
        ) as ReturnType<typeof readOriginalMainDshBusinessSettlement>;
        invokeSource(settlement.assertKnown, undefined, [], true);
        if (
          !budgetBinding ||
          budgetBinding.runtime !== runtime ||
          budgetBinding.source !== exactBudgetSource
        )
          aFail("DSH_A_BUDGET_BINDING_REQUIRED");
        const command = settlement.command as DshARecord;
        let native:
          | ReturnType<typeof readOriginalMainDshBootstrapAuthority>
          | undefined;
        const read = () =>
          body(
            { commandId: command.commandId },
            "read_budget_settlement_audience",
            { requestSource: "scheduler", bootstrapAuthority: realm },
            () => {
              requireProfile();
              native = invokeSource(
                readOriginalMainDshBootstrapAuthority,
                undefined,
                [realm, owner, source],
              ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
              invokeSource(native.assertCurrent, undefined, [], true);
              invokeSource(settlement.assertKnown, undefined, [], true);
              invokeSource(
                budgetBinding!.binding.assertLocal,
                undefined,
                [],
                true,
              );
              const outboxRow = get(
                "SELECT * FROM dsh_a_command_outbox WHERE command_id=?",
                [command.commandId],
              );
              if (!outboxRow) aFail("DSH_A_COMMAND_NOT_FOUND");
              const outbox = authorityBody("dsh_a_command_outbox", outboxRow);
              if (dshAJson(outbox.command) !== dshAJson(command))
                aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
              const output = captureIpcData(
                settlement.observation.output,
              ) as DshARecord;
              const basis = output.basis as DshARecord | undefined;
              const receipt = (basis?.commandReceipt ?? output.receipt) as
                | DshARecord
                | undefined;
              if (
                !receipt ||
                receipt.kind !== "dsh_command" ||
                (receipt.result !== "applied" &&
                  receipt.result !== "blocked") ||
                receipt.operationKey !== command.operationKey ||
                receipt.semanticPayloadHash !== command.semanticPayloadHash ||
                dshAJson(receipt.command) !== dshAJson(command)
              )
                aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
              {
                const row = get(
                  "SELECT * FROM dsh_a_owner_receipts WHERE scope_id=? AND command_id=?",
                  [outboxRow.scope_id, command.commandId],
                );
                if (
                  !row ||
                  dshAJson(
                    authorityBody("dsh_a_owner_receipts", row).receipt,
                  ) !== dshAJson(receipt)
                )
                  aFail("DSH_A_OWNER_RECEIPT_CONFLICT");
              }
              const mandateRow = get(
                "SELECT * FROM dsh_a_mandates WHERE scope_id=? AND mandate_id=? AND mandate_revision=?",
                [
                  outboxRow.scope_id,
                  command.mandateId,
                  command.mandateRevision,
                ],
              );
              if (!mandateRow) aFail("DSH_A_MANDATE_REQUIRED");
              const mandate = parseMandateProjection(
                authorityBody("dsh_a_mandates", mandateRow).projection,
              ).document;
              if (mandate.authorizationEpoch !== command.authorizationEpoch)
                aFail("DSH_A_MANDATE_CONFLICT");
              const memberRow = get(
                "SELECT * FROM dsh_a_budget_account_memberships WHERE scope_id=? AND account_id=? AND mandate_id=?",
                [outboxRow.scope_id, mandate.budgetRef, mandate.mandateId],
              );
              if (
                !memberRow ||
                memberRow.owner_id !== budgetBinding!.binding.ownerId ||
                memberRow.unit_profile !== "dsh_budget_usd_micros_v1"
              )
                aFail("DSH_A_BUDGET_BINDING_REQUIRED");
              const member = authorityBody(
                  "dsh_a_budget_account_memberships",
                  memberRow,
                ),
                origin = member.origin as DshARecord;
              if (
                !origin ||
                member.originDigest !==
                  dshAHash(["dsh-a-budget-observation-origin-v1", origin]) ||
                origin.ownerId !== memberRow.owner_id ||
                origin.accountId !== mandate.budgetRef ||
                typeof origin.authorityHash !== "string"
              )
                aFail("DSH_A_BUDGET_BINDING_CONFLICT");
              const scope = command.scope as DshARecord,
                auth = command.authScope as DshARecord;
              if (
                scope.profileId !== budgetBinding!.binding.profileId ||
                scope.workspaceId !== budgetBinding!.binding.workspaceId ||
                auth.tenantId !== (command.thread as DshARecord).tenantId
              )
                aFail("DSH_A_SCOPE_CONFLICT");
              return {
                storageScope: scope,
                tenantId: auth.tenantId,
                mandateId: mandate.mandateId,
                mandateRevision: mandate.revision,
                authorizationEpoch: mandate.authorizationEpoch,
                budgetAuthorityHash: origin.authorityHash,
                accountId: mandate.budgetRef,
                maxActiveWorks: mandate.limits.maxActiveWorks,
                maxDraftRequestsPerWork: mandate.limits.maxDraftRunsPerWork,
              };
            },
            "snapshot",
          ) as Omit<
            DshBudgetObservationAudience,
            "assertCurrent" | "assertLocal"
          >;
        const snapshot = aFreezeData(read());
        const assertLocal = () => {
          pureLocal();
          native!.assertLocal();
          budgetBinding!.binding.assertLocal();
          settlement.assertKnown();
          pureLocal();
        };
        const assertCurrent = () => {
          assertLocal();
          if (dshAJson(read()) !== dshAJson(snapshot))
            aFail("DSH_A_SETTLEMENT_AUDIENCE_STALE");
          assertLocal();
        };
        return aFreeze({ ...snapshot, assertCurrent, assertLocal });
      } finally {
        pending.delete(root);
        wake();
      }
    },
    readUserBudgetAudience(
      realm: unknown,
      userProof: object,
      bodyHash: string,
    ): DshUserBudgetAudience {
      if (realm !== source) aFail("DSH_A_ORIGINAL_SOURCE_REQUIRED");
      let nativeLocal: (() => void) | undefined,
        userLocal: (() => void) | undefined;
      const read = () =>
        body(
          userProof,
          "policy_control",
          { requestSource: "user", bodyHash, bootstrapAuthority: realm },
          (raw, user) => {
            requireProfile();
            dshAFields(raw, ["schemaVersion", "kind", "account", "mandate"]);
            if (raw.schemaVersion !== 1 || raw.kind !== "budget_config")
              aFail("DSH_A_BUDGET_CONFIGURATION_REQUIRED");
            dshAFields(raw.account, [
              "accountId",
              "tokenLimit",
              "costLimitMicros",
              "currency",
              "scale",
              "validUntil",
            ]);
            dshAFields(raw.mandate, [
              "tenantId",
              "mandateId",
              "mandateRevision",
            ]);
            const account = raw.account as DshARecord,
              mandate = raw.mandate as DshARecord;
            if (
              typeof account.accountId !== "string" ||
              !account.accountId ||
              account.currency !== "USD" ||
              account.scale !== 6 ||
              !aInteger(account.tokenLimit) ||
              aNumber(account.tokenLimit) < 1 ||
              !aInteger(account.costLimitMicros) ||
              aNumber(account.costLimitMicros) < 1 ||
              !aInteger(account.validUntil) ||
              aNumber(account.validUntil) < 1 ||
              typeof mandate.tenantId !== "string" ||
              !mandate.tenantId
            )
              aFail("DSH_A_BUDGET_CONFIGURATION_REQUIRED");
            const { domain, scopeId, scope } = userDomain(user, {
              bootstrapAuthority: realm,
            });
            const native = invokeSource(
              readOriginalMainDshBootstrapAuthority,
              undefined,
              [realm, owner, source],
            ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
            nativeLocal = native.assertLocal;
            userLocal = user!.assertLocal;
            const identity = budgetMandateEpoch(
              scopeId,
              mandate.mandateId,
              mandate.mandateRevision,
              domain.authorityEpoch,
            );
            const membership = get(
              "SELECT * FROM dsh_a_budget_account_memberships WHERE scope_id=? AND (mandate_id=? OR account_id=?)",
              [scopeId, mandate.mandateId, account.accountId],
            );
            if (
              membership &&
              (membership.mandate_id !== mandate.mandateId ||
                membership.account_id !== account.accountId)
            )
              aFail("DSH_A_BUDGET_BINDING_CONFLICT");
            if (identity.publishedMandateRevision !== null) {
              const original = authorityBody(
                  "dsh_a_mandates",
                  get(
                    "SELECT * FROM dsh_a_mandates WHERE scope_id=? AND mandate_id=? AND mandate_revision=?",
                    [
                      scopeId,
                      mandate.mandateId,
                      identity.publishedMandateRevision,
                    ],
                  )!,
                ),
                doc = parseMandateProjection(original.projection).document;
              if (doc.budgetRef !== account.accountId)
                aFail("DSH_A_BUDGET_BINDING_CONFLICT");
              const binding = readData(
                "dsh_a_source_bindings",
                "binding_id",
                doc.sourceBindingId,
              );
              if (
                !binding ||
                (binding.binding as DshARecord).authScope === undefined ||
                ((binding.binding as DshARecord).authScope as DshARecord)
                  .tenantId !== mandate.tenantId
              )
                aFail("DSH_A_SCOPE_CONFLICT");
            }
            return {
              kind: "main_dsh_user_budget_audience_v1",
              storageScope: scope,
              principalId: user!.principalId,
              tenantId: mandate.tenantId,
              mandateId: mandate.mandateId,
              mandateRevision: mandate.mandateRevision,
              ...identity,
              authorityId: domain.authorityId,
              issuerEpoch: domain.authorityEpoch,
              budgetAuthorityHash: dshAHash([
                "dsh-a-budget-authority-v1",
                {
                  storageScope: scope,
                  principalId: domain.principalId,
                  authorityId: domain.authorityId,
                  authorityEpoch: domain.authorityEpoch,
                },
              ]),
              accountId: account.accountId,
            };
          },
          "snapshot",
        ) as Omit<DshUserBudgetAudience, "assertCurrent" | "assertLocal">;
      const snapshot = aFreezeData(read());
      const assertLocal = () => {
        pureLocal();
        nativeLocal?.();
        userLocal?.();
        pureLocal();
      };
      const assertCurrent = () => {
        assertLocal();
        if (dshAJson(read()) !== dshAJson(snapshot))
          aFail("DSH_A_BUDGET_AUDIENCE_STALE");
        assertLocal();
      };
      return aFreeze({ ...snapshot, assertCurrent, assertLocal });
    },
    readBudgetObservationAudience(
      realm: unknown,
      mandateId: string,
    ): DshBudgetObservationAudience {
      if (typeof mandateId !== "string" || !mandateId || mandateId.length > 256)
        aFail("DSH_A_MANDATE_REQUIRED");
      if (!budgetBinding) aFail("DSH_A_BUDGET_BINDING_REQUIRED");
      let nativeLocal: (() => void) | undefined;
      const read = () =>
        body(
          { mandateId },
          "read_budget_audience",
          { requestSource: "scheduler", bootstrapAuthority: realm },
          () => {
            requireProfile();
            const native = invokeSource(
              readOriginalMainDshBootstrapAuthority,
              undefined,
              [realm, owner, source],
            ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
            nativeLocal = native.assertLocal;
            invokeSource(
              budgetBinding.binding.assertCurrent,
              undefined,
              [],
              true,
            );
            const domainRow = get(
              "SELECT * FROM dsh_a_domains WHERE profile_id=? AND workspace_id=?",
              [
                budgetBinding.binding.profileId,
                budgetBinding.binding.workspaceId,
              ],
            );
            if (!domainRow) aFail("DSH_A_DOMAIN_REQUIRED");
            const domain = captureIpcData(
              aJsonParse(domainRow.data_json as string),
            ) as DshARecord;
            if (
              domainRow.body_hash !==
              dshAHash(["dsh-a-authority-row-v1", "dsh_a_domains", domain])
            )
              aFail("DSH_A_DOMAIN_CONFLICT");
            const doc = get(
              "SELECT m.* FROM dsh_a_mandates m JOIN dsh_a_mandate_heads h ON h.scope_id=m.scope_id AND h.mandate_id=m.mandate_id AND h.mandate_revision=m.mandate_revision WHERE m.scope_id=? AND m.mandate_id=?",
              [domainRow.scope_id, mandateId],
            );
            if (!doc) aFail("DSH_A_MANDATE_REQUIRED");
            const stored = captureIpcData(
                aJsonParse(doc.data_json as string),
              ) as DshARecord,
              mandate = parseMandateProjection(stored.projection).document;
            if (
              doc.body_hash !==
                dshAHash([
                  "dsh-a-authority-row-v1",
                  "dsh_a_mandates",
                  stored,
                ]) ||
              mandate.status !== "active" ||
              dshMandateIssuerEpoch(stored) !== domain.authorityEpoch
            )
              aFail("DSH_A_MANDATE_CLOSED");
            const member = get(
              "SELECT * FROM dsh_a_budget_account_memberships WHERE scope_id=? AND account_id=? AND mandate_id=?",
              [domainRow.scope_id, mandate.budgetRef, mandateId],
            );
            if (
              !member ||
              member.owner_id !== budgetBinding.binding.ownerId ||
              member.unit_profile !== "dsh_budget_usd_micros_v1"
            )
              aFail("DSH_A_BUDGET_BINDING_REQUIRED");
            const binding = readData(
              "dsh_a_source_bindings",
              "binding_id",
              mandate.sourceBindingId,
            );
            if (!binding || binding.status !== "active")
              aFail("DSH_A_SOURCE_BINDING_CLOSED");
            const auth = (binding.binding as DshARecord)
              .authScope as DshARecord;
            return {
              storageScope: domain.storageScope,
              tenantId: auth.tenantId,
              mandateId,
              mandateRevision: mandate.revision,
              authorizationEpoch: mandate.authorizationEpoch,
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
              maxActiveWorks: mandate.limits.maxActiveWorks,
              maxDraftRequestsPerWork: mandate.limits.maxDraftRunsPerWork,
            };
          },
          "snapshot",
        ) as Omit<
          DshBudgetObservationAudience,
          "assertCurrent" | "assertLocal"
        >;
      const snapshot = aFreezeData(read()),
        version = currentRevision();
      const assertLocal = () => {
        pureLocal();
        nativeLocal?.();
        budgetBinding.binding.assertLocal();
        if (currentRevision() !== version)
          aFail("DSH_A_BUDGET_AUDIENCE_STALE");
      };
      const assertCurrent = () => {
        assertLocal();
        if (dshAJson(read()) !== dshAJson(snapshot))
          aFail("DSH_A_BUDGET_AUDIENCE_STALE");
        assertLocal();
      };
      return aFreeze({ ...snapshot, assertCurrent, assertLocal });
    },
  };
}
