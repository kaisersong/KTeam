import {
  parseDshSourceConfiguration, dshSourceScopeIdentity, dshSourceScopeKey, dshSourceModeId,
} from '../../../src/runtime/multi-agent/dsh-source-configuration.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import {
  dshAJson, dshAHash, dshAFields, dshASourceKey, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aJsonParse, aInteger, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'get' | 'requireProfile' | 'readData' | 'writeRow' | 'recordBindingRevision'
  | 'userDomain' | 'authorityWrite' | 'controlTargets' | 'body'
>;

export function createControlActions({
  get, requireProfile, readData, writeRow, recordBindingRevision, userDomain, authorityWrite,
  controlTargets, body,
}: Dependencies) {
  return {
    applyControl(frame: object, context: unknown) {
      return body(frame, "policy_control", context, (data, user) => {
        requireProfile();
        dshAFields(data, ["control", "expectedRevision"]);
        if (
          !aInteger(data.expectedRevision) ||
          aNumber(data.expectedRevision) < 0
        )
          aFail("DSH_A_CONTROL_INVALID");
        const { scopeId, scope } = userDomain(user, context);
        const control = data.control as DshARecord;
        if (control.kind === "mode") {
          dshAFields(control, ["kind", "identity", "mode", "epoch"]);
          const identity = dshSourceScopeIdentity(control.identity);
          if (
            (control.mode !== "off" &&
              control.mode !== "observe" &&
              control.mode !== "auto_draft") ||
            !aInteger(control.epoch) ||
            aNumber(control.epoch) < 1
          )
            aFail("DSH_A_CONTROL_INVALID");
          const scopeKey = dshSourceScopeKey(scope, identity),
            controlId = dshSourceModeId(scopeKey),
            canonicalHash = dshAHash(control),
            operationId = dshAHash([
              "dsh-a-mode-control-v1",
              scopeId,
              scopeKey,
              control.epoch,
            ]);
          const existing = get(
            "SELECT data_json FROM dsh_a_control_operations WHERE scope_id=? AND operation_id=?",
            [scopeId, operationId],
          );
          if (existing) {
            const prior = aJsonParse(
              existing.data_json as string,
            ) as DshARecord;
            if (prior.canonicalHash !== canonicalHash)
              aFail("DSH_A_CONTROL_CONFLICT");
            return { ok: true, control: prior.head, replayed: true };
          }
          const old = get(
            "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND control_id=?",
            [scopeId, controlId],
          );
          if (
            aNumber(data.expectedRevision) !==
              (old ? aNumber(old.revision) : 0) ||
            (old && aNumber(control.epoch) <= aNumber(old.epoch))
          )
            aFail("DSH_A_CONTROL_CAS_CONFLICT");
          const revision = old ? aNumber(old.revision) + 1 : 1;
          const head = {
            schemaVersion: 1,
            controlId,
            scopeKey,
            identity,
            recordKind: "policy",
            axis: "mode",
            epoch: control.epoch,
            revision,
            operationId,
            value: { mode: control.mode },
          };
          const operation = {
            schemaVersion: 1,
            operationId,
            controlId,
            scopeKey,
            recordKind: "policy",
            axis: "mode",
            targetEpoch: control.epoch,
            previousRevision: data.expectedRevision,
            canonicalHash,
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
              record_kind: "policy",
              axis_or_leaf: "mode",
              target_epoch: control.epoch,
              previous_revision: data.expectedRevision,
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
              record_kind: "policy",
              axis_or_leaf: "mode",
              epoch: control.epoch,
              revision,
              operation_id: operationId,
            },
            head,
            Boolean(old),
          );
          controlTargets(scopeId, head);
          return { ok: true, control: head };
        }
        if (control.kind === "scope_policy") {
          dshAFields(control, ["kind", "identity", "axis", "allowed", "epoch"]);
          if (
            (control.axis !== "mandate" &&
              control.axis !== "egress" &&
              control.axis !== "privacy" &&
              control.axis !== "readonly") ||
            typeof control.allowed !== "boolean" ||
            !aInteger(control.epoch) ||
            aNumber(control.epoch) < 1
          )
            aFail("DSH_A_CONTROL_INVALID");
          const identity = dshSourceScopeIdentity(control.identity),
            scopeKey = dshSourceScopeKey(scope, identity),
            axis = control.axis;
          const controlId =
            "dsh-policy:" + dshAHash(["dsh-policy-v1", scopeKey, axis]);
          const canonicalHash = dshAHash(control),
            operationId = dshAHash([
              "dsh-a-scope-policy-v1",
              scopeId,
              scopeKey,
              axis,
              control.epoch,
            ]);
          const prior = get(
            "SELECT data_json FROM dsh_a_control_operations WHERE scope_id=? AND operation_id=?",
            [scopeId, operationId],
          );
          if (prior) {
            const old = captureIpcData(
              aJsonParse(prior.data_json as string),
            ) as DshARecord;
            if (old.canonicalHash !== canonicalHash)
              aFail("DSH_A_CONTROL_CONFLICT");
            return { ok: true, control: old.head, replayed: true };
          }
          const old = get(
            "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND control_id=?",
            [scopeId, controlId],
          );
          if (
            aNumber(data.expectedRevision) !==
              (old ? aNumber(old.revision) : 0) ||
            (old && aNumber(control.epoch) <= aNumber(old.epoch))
          )
            aFail("DSH_A_CONTROL_CAS_CONFLICT");
          const revision = old ? aNumber(old.revision) + 1 : 1,
            head = {
              schemaVersion: 1,
              controlId,
              scopeKey,
              identity,
              recordKind: "policy",
              axis,
              epoch: control.epoch,
              revision,
              operationId,
              value: { allowed: control.allowed, restriction: null },
            };
          const operation = {
            schemaVersion: 1,
            operationId,
            controlId,
            scopeKey,
            recordKind: "policy",
            axis,
            targetEpoch: control.epoch,
            previousRevision: data.expectedRevision,
            canonicalHash,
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
              record_kind: "policy",
              axis_or_leaf: axis,
              target_epoch: control.epoch,
              previous_revision: data.expectedRevision,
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
              record_kind: "policy",
              axis_or_leaf: axis,
              epoch: control.epoch,
              revision,
              operation_id: operationId,
            },
            head,
            Boolean(old),
          );
          controlTargets(scopeId, head);
          return { ok: true, control: head };
        }
        if (control.kind === "source_setup") {
          dshAFields(control, ["kind", "setup"]);
          const setup = control.setup as DshARecord;
          dshAFields(setup, [
            "schemaVersion",
            "setupId",
            "tenantId",
            "candidateRepository",
            "mode",
            "accountId",
            "minimumIntervalMs",
            "selection",
            "issueRefs",
          ]);
          dshAFields(setup.candidateRepository, ["owner", "repo"]);
          const selected = setup.selection as DshARecord;
          dshAFields(
            selected,
            selected.kind === "issue_ids"
              ? ["kind", "issueIds"]
              : ["kind", "match", "labelIds"],
          );
          const selectedIds =
            selected.kind === "issue_ids"
              ? selected.issueIds
              : selected.labelIds;
          if (
            (selected.kind !== "issue_ids" && selected.kind !== "label_ids") ||
            (selected.kind === "label_ids" && selected.match !== "all") ||
            !Array.isArray(selectedIds) ||
            !selectedIds.length ||
            selectedIds.length > 1000
          )
            aFail("DSH_A_SOURCE_CONFIG_INVALID");
          for (let i = 0; i < selectedIds.length; i++) {
            if (
              typeof selectedIds[i] !== "string" ||
              !selectedIds[i] ||
              selectedIds[i].length > 256
            )
              aFail("DSH_A_SOURCE_CONFIG_INVALID");
            for (let j = 0; j < i; j++)
              if (selectedIds[j] === selectedIds[i])
                aFail("DSH_A_SOURCE_CONFIG_INVALID");
          }
          if (
            setup.schemaVersion !== 1 ||
            typeof setup.setupId !== "string" ||
            !setup.setupId ||
            typeof setup.tenantId !== "string" ||
            !setup.tenantId ||
            (setup.mode !== "off" && setup.mode !== "observe") ||
            typeof setup.accountId !== "string" ||
            !setup.accountId ||
            !aInteger(setup.minimumIntervalMs) ||
            aNumber(setup.minimumIntervalMs) < 1000
          )
            aFail("DSH_A_SOURCE_CONFIG_INVALID");
          if (!Array.isArray(setup.issueRefs) || setup.issueRefs.length > 1000)
            aFail("DSH_A_SOURCE_CONFIG_INVALID");
          for (let i = 0; i < setup.issueRefs.length; i++) {
            const ref = setup.issueRefs[i];
            dshAFields(ref, ["issueId", "issueNumber"]);
            if (
              typeof ref.issueId !== "string" ||
              !ref.issueId ||
              !aInteger(ref.issueNumber) ||
              aNumber(ref.issueNumber) < 1
            )
              aFail("DSH_A_SOURCE_CONFIG_INVALID");
            let found = false;
            for (let j = 0; j < selectedIds.length; j++)
              if (selectedIds[j] === ref.issueId) found = true;
            if (!found) aFail("DSH_A_SOURCE_CONFIG_INVALID");
            for (let j = 0; j < i; j++)
              if (
                setup.issueRefs[j].issueId === ref.issueId ||
                setup.issueRefs[j].issueNumber === ref.issueNumber
              )
                aFail("DSH_A_SOURCE_CONFIG_INVALID");
          }
          if (
            (selected.kind === "issue_ids" &&
              setup.issueRefs.length !== selectedIds.length) ||
            (selected.kind === "label_ids" && setup.issueRefs.length)
          )
            aFail("DSH_A_SOURCE_CONFIG_INVALID");
          const candidate = setup.candidateRepository as DshARecord;
          if (
            typeof candidate.owner !== "string" ||
            typeof candidate.repo !== "string" ||
            !candidate.owner ||
            !candidate.repo ||
            candidate.owner.length > 39 ||
            candidate.repo.length > 100
          )
            aFail("DSH_A_SOURCE_CONFIG_INVALID");
          const old = get(
            "SELECT * FROM dsh_a_source_setups WHERE setup_id=?",
            [setup.setupId],
          );
          if (
            (old && old.scope_id !== scopeId) ||
            aNumber(data.expectedRevision) !== (old ? aNumber(old.revision) : 0)
          )
            aFail("DSH_A_SOURCE_CONFIG_CAS_CONFLICT");
          const revision = old ? aNumber(old.revision) + 1 : 1,
            value = {
              schemaVersion: 1,
              scopeId,
              revision,
              configuration: setup,
              configurationHash: dshAHash(setup),
              userIntentHash: user!.bodyHash,
            };
          authorityWrite(
            "dsh_a_source_setups",
            { setup_id: setup.setupId },
            {
              scope_id: scopeId,
              revision,
              configuration_hash: value.configurationHash,
            },
            value,
            Boolean(old),
          );
          return { ok: true, configuration: value };
        }
        if (control.kind !== "source_config") aFail("DSH_A_CONTROL_INVALID");
        dshAFields(control, ["kind", "configuration"]);
        const configuration = parseDshSourceConfiguration(
            control.configuration,
          ),
          binding = configuration.binding as DshARecord,
          auth = binding.authScope as DshARecord;
        if (auth.workspaceId !== scope.workspaceId)
          aFail("DSH_A_SOURCE_CONFIG_SCOPE");
        const existing = readData(
          "dsh_a_source_bindings",
          "binding_id",
          binding.bindingId as string,
        );
        if (existing && dshAJson(existing.binding) !== dshAJson(binding))
          aFail("DSH_A_REBIND_REQUIRES_FENCE");
        if (!existing) {
          const row = { binding, status: "active", revision: 1 };
          writeRow(
            "dsh_a_source_bindings",
            { binding_id: binding.bindingId },
            { source_key: dshASourceKey(binding.provider, auth), revision: 1 },
            row,
          );
          recordBindingRevision(row);
        }
        const old = get(
          "SELECT * FROM dsh_a_source_configuration_heads WHERE binding_id=?",
          [binding.bindingId],
        );
        if (
          aNumber(data.expectedRevision) !== (old ? aNumber(old.revision) : 0)
        )
          aFail("DSH_A_SOURCE_CONFIG_CAS_CONFLICT");
        const revision = old ? aNumber(old.revision) + 1 : 1,
          value = {
            schemaVersion: 1,
            scopeId,
            revision,
            configuration,
            configurationHash: dshAHash(configuration),
            userIntentHash: user!.bodyHash,
          };
        authorityWrite(
          "dsh_a_source_configurations",
          { binding_id: binding.bindingId, revision },
          { scope_id: scopeId, configuration_hash: value.configurationHash },
          value,
        );
        authorityWrite(
          "dsh_a_source_configuration_heads",
          { binding_id: binding.bindingId },
          { revision },
          { schemaVersion: 1, bindingId: binding.bindingId, revision },
          Boolean(old),
        );
        return { ok: true, configuration: value };
      });
    },
  };
}
