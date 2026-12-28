import { dshMandateIssuerEpoch } from '../../../src/runtime/multi-agent/dsh-admission-authority-data.js';
import { parseDshEgressPolicy } from '../../../src/runtime/multi-agent/dsh-egress-policy-data.js';
import { parseMandateProjection } from '../../../src/runtime/admission/parse.js';
import { hashMandateProjection } from '../../../src/runtime/admission/hash.js';
import {
  dshSourceScopeIdentity, dshSourceScopeKey,
} from '../../../src/runtime/multi-agent/dsh-source-configuration.js';
import { readOriginalDshBudgetObservation } from '../harness-optimization-service.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import {
  dshAJson, dshAHash, dshAFields, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aJsonParse, aInteger, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'budgetBinding' | 'invokeSource' | 'get' | 'requireProfile' | 'readData' | 'writeRow'
  | 'userDomain' | 'authorityWrite' | 'userLeaf' | 'controlTargets' | 'authorityBody'
  | 'budgetMandateEpoch' | 'body'
>;

export function createPolicyActions({
  budgetBinding, invokeSource, get, requireProfile, readData, writeRow, userDomain,
  authorityWrite, userLeaf, controlTargets, authorityBody, budgetMandateEpoch, body,
}: Dependencies) {
  return {
    publishEgressPolicy(frame: object, context: unknown) {
      return body(frame, "policy_control", context, (data, user) => {
        requireProfile();
        dshAFields(data, [
          "sourceBindingId",
          "mandateId",
          "policy",
          "expectedRevision",
        ]);
        if (
          typeof data.sourceBindingId !== "string" ||
          !data.sourceBindingId ||
          typeof data.mandateId !== "string" ||
          !data.mandateId ||
          !aInteger(data.expectedRevision) ||
          aNumber(data.expectedRevision) < 0
        )
          aFail("DSH_A_EGRESS_POLICY_INVALID");
        const { scopeId, scope } = userDomain(user, context),
          policy = parseDshEgressPolicy(data.policy);
        const stored = readData(
          "dsh_a_source_bindings",
          "binding_id",
          data.sourceBindingId,
        );
        if (!stored || stored.status !== "active")
          aFail("DSH_A_SOURCE_BINDING_CLOSED");
        const binding = stored.binding as DshARecord,
          auth = binding.authScope as DshARecord;
        if (auth.workspaceId !== scope.workspaceId) aFail("DSH_A_EGRESS_SCOPE");
        const identity = dshSourceScopeIdentity({
          kind: "mandate",
          tenantId: auth.tenantId,
          workspaceId: auth.workspaceId,
          provider: "github",
          repositoryId: auth.repositoryId,
          sourceBindingId: binding.bindingId,
          mandateId: data.mandateId,
        });
        const scopeKey = dshSourceScopeKey(scope, identity),
          controlId =
            "dsh-leaf:" +
            dshAHash(["dsh-authorization-leaf-v1", scopeKey, "egress"]);
        const policyHash = dshAHash([
          "dsh-a-egress-policy-v1",
          scope,
          identity,
          policy,
        ]);
        const operationId = dshAHash([
          "dsh-a-egress-control-v1",
          scopeId,
          scopeKey,
          policy.epoch,
        ]);
        const existing = get(
          "SELECT data_json FROM dsh_a_control_operations WHERE scope_id=? AND operation_id=?",
          [scopeId, operationId],
        );
        if (existing) {
          const old = captureIpcData(
            aJsonParse(existing.data_json as string),
          ) as DshARecord;
          if (old.canonicalHash !== policyHash) aFail("DSH_A_EGRESS_CONFLICT");
          return { ok: true, policy: old.head, replayed: true };
        }
        const old = get(
          "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND control_id=?",
          [scopeId, controlId],
        );
        if (
          aNumber(data.expectedRevision) !==
            (old ? aNumber(old.revision) : 0) ||
          (old && aNumber(policy.epoch) <= aNumber(old.epoch))
        )
          aFail("DSH_A_EGRESS_CAS_CONFLICT");
        const revision = old ? aNumber(old.revision) + 1 : 1;
        const ownerValue = {
          policyRef: policy.policyRef,
          policyHash,
          provider: policy.provider,
          destinationRef: policy.destinationRef,
          purposes: policy.purposes,
          enabled: policy.enabled,
        };
        const head = {
          schemaVersion: 1,
          controlId,
          scopeKey,
          identity,
          recordKind: "leaf",
          axis: "egress",
          epoch: policy.epoch,
          revision,
          operationId,
          value: policy,
          policyHash,
          ownerValue,
        };
        const operation = {
          schemaVersion: 1,
          operationId,
          controlId,
          scopeKey,
          recordKind: "leaf",
          axis: "egress",
          targetEpoch: policy.epoch,
          previousRevision: data.expectedRevision,
          canonicalHash: policyHash,
          domainsHash: dshAHash([]),
          semanticKey: operationId,
          head,
        };
        authorityWrite(
          "dsh_a_control_operations",
          { scope_id: scopeId, operation_id: operationId },
          {
            control_id: controlId,
            scope_key: scopeKey,
            record_kind: "leaf",
            axis_or_leaf: "egress",
            target_epoch: policy.epoch,
            previous_revision: data.expectedRevision,
            canonical_hash: policyHash,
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
            axis_or_leaf: "egress",
            epoch: policy.epoch,
            revision,
            operation_id: operationId,
          },
          head,
          Boolean(old),
        );
        controlTargets(scopeId, head);
        return { ok: true, policy: head };
      });
    },
    putMandate(frame: object, context: unknown) {
      return body(frame, "mandate_control", context, (data, user) => {
        requireProfile();
        dshAFields(data, ["projection", "expectedHeadRevision"]);
        if (
          !aInteger(data.expectedHeadRevision) ||
          aNumber(data.expectedHeadRevision) < 0
        )
          aFail("DSH_A_MANDATE_INVALID");
        const { scopeId, domain } = userDomain(user, context),
          projection = parseMandateProjection(data.projection),
          document = projection.document;
        if (document.issuedByUserId !== user!.principalId)
          aFail("DSH_A_MANDATE_SCOPE");
        if (
          projection.workProfile.state === "known" &&
          projection.workProfile.value.executionProfile !== "model_text_only_v1"
        )
          aFail("DSH_A_READONLY_QUALIFICATION_REQUIRED");
        const binding = readData(
          "dsh_a_source_bindings",
          "binding_id",
          document.sourceBindingId,
        );
        if (
          !binding ||
          binding.status !== "active" ||
          (binding.binding as DshARecord).provider !== "github"
        )
          aFail("DSH_A_SOURCE_BINDING_CLOSED");
        const account = get(
          "SELECT * FROM dsh_a_budget_account_memberships WHERE scope_id=? AND account_id=? AND mandate_id=?",
          [scopeId, document.budgetRef, document.mandateId],
        );
        if (
          !account ||
          !domain.budget ||
          account.owner_id !== (domain.budget as DshARecord).ownerId ||
          account.unit_profile !== "dsh_budget_usd_micros_v1"
        )
          aFail("DSH_A_BUDGET_BINDING_REQUIRED");
        const previous = get(
          "SELECT revision,mandate_revision FROM dsh_a_mandate_heads WHERE scope_id=? AND mandate_id=?",
          [scopeId, document.mandateId],
        );
        const hash = hashMandateProjection({
            ...projection,
            contentHash: null,
          }),
          value = {
            schemaVersion: 2,
            scopeId,
            issuerEpoch: domain.authorityEpoch,
            projection: { ...projection, contentHash: hash },
          };
        const existing = get(
          "SELECT data_json FROM dsh_a_mandates WHERE scope_id=? AND mandate_id=? AND mandate_revision=?",
          [scopeId, document.mandateId, document.revision],
        );
        if (existing) {
          const accepted = captureIpcData(
            aJsonParse(existing.data_json as string),
          ) as DshARecord;
          if (
            dshAJson(accepted.projection) !== dshAJson(value.projection) ||
            dshMandateIssuerEpoch(accepted) !== domain.authorityEpoch
          )
            aFail("DSH_A_MANDATE_CONTENT_CONFLICT");
          return {
            ok: true,
            mandate: value,
            headRevision: previous?.revision,
            replayed: true,
          };
        }
        if (
          aNumber(data.expectedHeadRevision) !==
            (previous ? aNumber(previous.revision) : 0) ||
          document.revision !==
            (previous ? aNumber(previous.mandate_revision) + 1 : 1)
        )
          aFail("DSH_A_MANDATE_CAS_CONFLICT");
        const previousDocument = previous
          ? parseMandateProjection(
              authorityBody(
                "dsh_a_mandates",
                get(
                  "SELECT * FROM dsh_a_mandates WHERE scope_id=? AND mandate_id=? AND mandate_revision=?",
                  [scopeId, document.mandateId, previous.mandate_revision],
                )!,
              ).projection,
            ).document
          : undefined;
        const expectedEpoch = previousDocument
          ? previousDocument.authorizationEpoch + 1
          : aNumber(domain.authorityEpoch);
        if (document.authorizationEpoch !== expectedEpoch)
          aFail("DSH_A_MANDATE_EPOCH_CONFLICT");
        const revision = previous ? aNumber(previous.revision) + 1 : 1;
        authorityWrite(
          "dsh_a_mandates",
          {
            scope_id: scopeId,
            mandate_id: document.mandateId,
            mandate_revision: document.revision,
          },
          { source_binding_id: document.sourceBindingId, content_hash: hash },
          value,
        );
        authorityWrite(
          "dsh_a_mandate_heads",
          { scope_id: scopeId, mandate_id: document.mandateId },
          { revision, mandate_revision: document.revision },
          {
            schemaVersion: 1,
            scopeId,
            mandateId: document.mandateId,
            revision,
            mandateRevision: document.revision,
          },
          Boolean(previous),
        );
        const auth = (binding.binding as DshARecord).authScope as DshARecord,
          sourceIdentity = dshSourceScopeIdentity({
            kind: "sourceBinding",
            tenantId: auth.tenantId,
            workspaceId: auth.workspaceId,
            provider: "github",
            repositoryId: auth.repositoryId,
            sourceBindingId: document.sourceBindingId,
          });
        const mandateIdentity = dshSourceScopeIdentity({
          ...sourceIdentity,
          kind: "mandate",
          mandateId: document.mandateId,
        });
        userLeaf(scopeId, user!.storageScope, sourceIdentity, "source_auth", {
          authScope: auth,
          sourceBindingVersion: (binding.binding as DshARecord)
            .sourceBindingVersion,
          roleMappingVersion: (binding.binding as DshARecord)
            .roleMappingVersion,
          provenanceVersion: (binding.binding as DshARecord).provenanceVersion,
          status: binding.status,
          attestationRef: "dsh-a-source-binding:" + document.sourceBindingId,
        });
        userLeaf(
          scopeId,
          user!.storageScope,
          mandateIdentity,
          "mandate",
          document as unknown as DshARecord,
        );
        if (projection.workProfile.state === "known")
          userLeaf(
            scopeId,
            user!.storageScope,
            mandateIdentity,
            "readonly",
            projection.workProfile.value as unknown as DshARecord,
          );
        return { ok: true, mandate: value, headRevision: revision };
      });
    },
    pinBudget(receipt: object, context: unknown) {
      return body(receipt, "pin_budget", context, (data) => {
        requireProfile();
        const view = data as ReturnType<
          typeof readOriginalDshBudgetObservation
        >;
        const account = view.status.account;
        if (
          view.kind !== "ledger_observation" ||
          account.owner_id !== view.ownerId ||
          view.ownerId !== budgetBinding!.binding.ownerId ||
          view.profileId !== budgetBinding!.binding.profileId ||
          view.workspaceId !== budgetBinding!.binding.workspaceId ||
          account.profile_id !== view.profileId ||
          account.workspace_id !== view.workspaceId ||
          account.currency !== "USD" ||
          account.scale !== 6
        )
          aFail("DSH_A_BUDGET_BINDING_CONFLICT");
        const row = get(
          "SELECT * FROM dsh_a_domains WHERE profile_id=? AND workspace_id=?",
          [view.profileId, view.workspaceId],
        );
        if (!row) aFail("DSH_A_DOMAIN_REQUIRED");
        const old = captureIpcData(
          aJsonParse(row.data_json as string),
        ) as DshARecord;
        const mandateEpoch = budgetMandateEpoch(
          row.scope_id,
          account.mandate_id,
          account.mandate_revision,
          old.authorityEpoch,
        );
        if (
          account.authorization_epoch !== mandateEpoch.authorizationEpoch ||
          account.authority_hash !==
            dshAHash([
              "dsh-a-budget-authority-v1",
              {
                storageScope: old.storageScope,
                principalId: old.principalId,
                authorityId: old.authorityId,
                authorityEpoch: old.authorityEpoch,
              },
            ])
        )
          aFail("DSH_A_BUDGET_AUTHORITY_CONFLICT");
        const membership = get(
          "SELECT * FROM dsh_a_budget_account_memberships WHERE scope_id=? AND (account_id=? OR mandate_id=?)",
          [row.scope_id, account.account_id, account.mandate_id],
        );
        if (
          membership &&
          (membership.account_id !== account.account_id ||
            membership.mandate_id !== account.mandate_id ||
            membership.owner_id !== view.ownerId ||
            membership.unit_profile !== "dsh_budget_usd_micros_v1")
        )
          aFail("DSH_A_BUDGET_BINDING_CONFLICT");
        if (
          row.budget_owner_id !== null &&
          (row.budget_owner_id !== view.ownerId ||
            row.budget_unit_profile !== "dsh_budget_usd_micros_v1")
        )
          aFail("DSH_A_BUDGET_BINDING_CONFLICT");
        if (!membership) {
          const origin = {
            kind: "ledger_observation",
            ownerId: view.ownerId,
            ownerEpoch: view.ownerEpoch,
            accountId: account.account_id,
            accountRevision: account.revision,
            authorityHash: account.authority_hash,
          };
          const originDigest = dshAHash([
            "dsh-a-budget-observation-origin-v1",
            origin,
          ]);
          const value = {
            schemaVersion: 1,
            scopeId: row.scope_id,
            accountId: account.account_id,
            mandateId: account.mandate_id,
            ownerId: view.ownerId,
            unitProfile: "dsh_budget_usd_micros_v1",
            originDigest,
            origin,
          };
          authorityWrite(
            "dsh_a_budget_account_memberships",
            { scope_id: row.scope_id, account_id: account.account_id },
            {
              mandate_id: account.mandate_id,
              owner_id: view.ownerId,
              unit_profile: "dsh_budget_usd_micros_v1",
              origin_digest: originDigest,
            },
            value,
          );
        }
        if (row.budget_owner_id !== null)
          return {
            ok: true,
            enrollment: old,
            qualified: false,
            replayed: Boolean(membership),
          };
        if (row.state !== "pending_baseline" && row.state !== "off")
          aFail("DSH_A_BUDGET_BINDING_CONFLICT");
        invokeSource(budgetBinding!.binding.assertCurrent, undefined, [], true);
        invokeSource(budgetBinding!.binding.assertLocal, undefined, [], true);
        const next = {
          ...old,
          revision: aNumber(row.revision) + 1,
          budget: {
            ownerId: view.ownerId,
            accountId: account.account_id,
            unitProfile: "dsh_budget_usd_micros_v1",
          },
        };
        writeRow(
          "dsh_a_domains",
          { scope_id: row.scope_id },
          {
            profile_id: row.profile_id,
            workspace_id: row.workspace_id,
            principal_id: row.principal_id,
            budget_owner_id: view.ownerId,
            budget_account_id: account.account_id,
            budget_unit_profile: "dsh_budget_usd_micros_v1",
            authority_id: row.authority_id,
            authority_epoch: row.authority_epoch,
            revision: next.revision,
            state: row.state,
            body_hash: dshAHash([
              "dsh-a-authority-row-v1",
              "dsh_a_domains",
              next,
            ]),
          },
          next,
          true,
        );
        return { ok: true, enrollment: next, qualified: false };
      });
    },
  };
}
