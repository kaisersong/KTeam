import { readOriginalGithubSourceScan } from '../dsh-github-source-scan.js';
import {
  parseGithubSourceScan, planGithubSourceRows, validateGithubSourceRelations,
  type GithubSourceStorageRow,
} from '../../../src/runtime/multi-agent/dsh-github-source-storage.js';
import { readOriginalGithubSourceSetupResult } from '../dsh-github-source-session.js';
import {
  parseDshSourceConfiguration, dshSourceScopeKey, dshSourceModeId,
} from '../../../src/runtime/multi-agent/dsh-source-configuration.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import {
  dshAJson, dshAHash, dshASourceKey, dshAInputKey, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aJsonParse, aPush, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'get' | 'requireProfile' | 'readData' | 'writeRow' | 'recordBindingRevision'
  | 'importInput' | 'capturedGithubRow' | 'authorityWrite' | 'sourceControlRecord'
  | 'controlTargets' | 'body'
>;

export function createGithubSourceActions({
  get, requireProfile, readData, writeRow, recordBindingRevision, importInput,
  capturedGithubRow, authorityWrite, sourceControlRecord, controlTargets, body,
}: Dependencies) {
  return {
    commitGithubSourceScan(session: object, token: object, context: unknown) {
      return body(
        token,
        "commit_source_scan",
        context,
        (data) => {
          requireProfile();
          const original = data as ReturnType<
              typeof readOriginalGithubSourceScan
            >,
            scan = parseGithubSourceScan(original.data),
            authority = original.authority!;
          if (
            authority.kind !== "source_binding" ||
            authority.sourceBindingId !== scan.bindingId ||
            authority.sourceBindingRevision !== scan.bindingRevision ||
            authority.credentialEpoch !== scan.authScope.credentialEpoch ||
            authority.providerAccountId !== scan.authScope.providerAccountId ||
            authority.repository.repositoryId !==
              scan.boundRepository.repositoryId
          )
            aFail("DSH_A_SOURCE_SCAN_SCOPE");
          const head = get(
            "SELECT revision FROM dsh_a_source_configuration_heads WHERE binding_id=?",
            [scan.bindingId],
          );
          if (!head || head.revision !== authority.configurationRevision)
            aFail("DSH_A_SOURCE_CONFIG_STALE");
          const existingScan = get(
            "SELECT data_json FROM dsh_a_source_scans WHERE scan_id=?",
            [scan.scanId],
          );
          const canonical: DshARecord[] = [];
          for (let i = 0; i < scan.candidates.length; i++) {
            const candidate = scan.candidates[i]!,
              envelope = candidate.envelope as DshARecord,
              inputId = "dsh-input:" + dshAInputKey(envelope),
              input = readData("dsh_a_inbox", "input_id", inputId);
            if (input) aPush(canonical, input);
          }
          const planned = planGithubSourceRows(scan, canonical);
          validateGithubSourceRelations(planned);
          if (existingScan) {
            const original = get(
              "SELECT * FROM dsh_a_source_scans WHERE scan_id=?",
              [scan.scanId],
            )!;
            capturedGithubRow("dsh_a_source_scans", original);
            if (
              original.data_json !== planned.scan.json ||
              original.body_hash !== planned.scan.hash ||
              original.binding_id !== scan.bindingId ||
              original.binding_revision !== scan.bindingRevision ||
              original.read_set_id !== scan.selected.readSetId
            )
              aFail("DSH_A_SOURCE_SCAN_CONFLICT");
            return { ok: true, scanId: scan.scanId, replayed: true };
          }
          const checkpoint = get(
            "SELECT revision FROM dsh_a_source_content_checkpoints WHERE binding_id=?",
            [scan.bindingId],
          );
          if (
            (checkpoint ? checkpoint.revision : 0) !==
            scan.previousCheckpointRevision
          )
            aFail("DSH_A_SOURCE_CHECKPOINT_CAS_CONFLICT");
          for (let i = 0; i < planned.imports.length; i++)
            importInput(planned.imports[i]);
          const configured = get(
            "SELECT c.scope_id FROM dsh_a_source_configurations c JOIN dsh_a_source_configuration_heads h ON h.binding_id=c.binding_id AND h.revision=c.revision WHERE c.binding_id=?",
            [scan.bindingId],
          );
          if (!configured) aFail("DSH_A_SOURCE_CONFIG_REQUIRED");
          for (let i = 0; i < scan.candidates.length; i++) {
            const observed = scan.candidates[i]!.envelope as DshARecord,
              inputId = "dsh-input:" + dshAInputKey(observed);
            if (observed.kind === "snapshot" || observed.kind === "deleted")
              sourceControlRecord(
                configured.scope_id,
                inputId,
                aNumber(observed.provenanceVersion),
                scan.scanId,
                observed.kind === "snapshot",
              );
          }
          const write = (row: GithubSourceStorageRow, replace = false) =>
            writeRow(
              row.table,
              row.key,
              { ...row.index, body_hash: row.hash },
              row.data,
              replace,
            );
          write(planned.scan);
          for (let i = 0; i < planned.reads.length; i++)
            write(planned.reads[i]!);
          for (let i = 0; i < planned.snapshots.length; i++)
            write(planned.snapshots[i]!);
          write(planned.readSet);
          // Only complete original reads may advance the original durable cut.
          if (planned.checkpoint)
            write(planned.checkpoint, Boolean(checkpoint));
          return {
            ok: true,
            scanId: scan.scanId,
            readSetId: scan.selected.readSetId,
            importedInputs: planned.imports.length,
            checkpointRevision:
              planned.checkpoint?.data.revision ??
              scan.previousCheckpointRevision,
          };
        },
        true,
        session,
      );
    },
    commitGithubSourceSetup(session: object, result: object, context: unknown) {
      return body(
        result,
        "commit_source_setup",
        context,
        (data) => {
          requireProfile();
          const view = data as ReturnType<
            typeof readOriginalGithubSourceSetupResult
          >;
          const row = get(
            "SELECT * FROM dsh_a_source_setups WHERE setup_id=?",
            [view.setupId],
          );
          if (!row || row.revision !== view.configurationRevision)
            aFail("DSH_A_SOURCE_CONFIG_STALE");
          const stored = captureIpcData(
              aJsonParse(row.data_json as string),
            ) as DshARecord,
            setup = stored.configuration as DshARecord;
          if (
            row.body_hash !==
              dshAHash([
                "dsh-a-authority-row-v1",
                "dsh_a_source_setups",
                stored,
              ]) ||
            dshAJson(setup.candidateRepository) !==
              dshAJson(view.candidateRepository) ||
            setup.tenantId !== view.tenantId ||
            setup.mode !== "observe"
          )
            aFail("DSH_A_SOURCE_CONFIG_CONFLICT");
          const domainRow = get(
            "SELECT * FROM dsh_a_domains WHERE scope_id=?",
            [row.scope_id],
          );
          if (
            !domainRow ||
            domainRow.profile_id !== view.profileId ||
            domainRow.workspace_id !== view.workspaceId
          )
            aFail("DSH_A_SOURCE_CONFIG_SCOPE");
          const scope = {
            profileId: view.profileId,
            workspaceId: view.workspaceId,
          };
          const bindingId =
            "dsh-source-binding:" +
            dshAHash([
              "dsh-github-source-binding-v1",
              scope,
              view.tenantId,
              view.repository.repositoryId,
            ]);
          const connectionId =
            "dsh-source-connection:" +
            dshAHash([
              "dsh-github-source-connection-v1",
              scope,
              view.setupId,
              view.providerAccountId,
            ]);
          const binding = {
            bindingId,
            provider: "github",
            authScope: {
              tenantId: view.tenantId,
              workspaceId: view.workspaceId,
              connectionId,
              providerAccountId: view.providerAccountId,
              repositoryId: view.repository.repositoryId,
              credentialEpoch: 1,
            },
            sourceBindingVersion: 1,
            roleMappingVersion: 1,
            provenanceVersion: 1,
          };
          const accountId =
            "dsh-source-read:" +
            dshAHash(["dsh-github-source-account-v1", scope, bindingId]);
          const configuration = {
            schemaVersion: 1,
            binding,
            repository: view.repository,
            mode: "observe",
            selection: setup.selection,
            issueRefs: setup.issueRefs,
            accountId,
            minimumIntervalMs: setup.minimumIntervalMs,
          };
          parseDshSourceConfiguration(configuration);
          const existing = readData(
            "dsh_a_source_bindings",
            "binding_id",
            bindingId,
          );
          if (existing && dshAJson(existing.binding) !== dshAJson(binding))
            aFail("DSH_A_REBIND_REQUIRES_FENCE");
          const prior = get(
            "SELECT revision FROM dsh_a_source_configuration_heads WHERE binding_id=?",
            [bindingId],
          );
          if (prior) {
            const previous = get(
              "SELECT data_json FROM dsh_a_source_configurations WHERE binding_id=? AND revision=?",
              [bindingId, prior.revision],
            );
            if (
              !previous ||
              dshAJson(
                (aJsonParse(previous.data_json as string) as DshARecord)
                  .configuration,
              ) !== dshAJson(configuration)
            )
              aFail("DSH_A_SOURCE_CONFIG_CONFLICT");
            return {
              ok: true,
              bindingId,
              configurationRevision: prior.revision,
            };
          }
          if (!existing) {
            const b = { binding, status: "active", revision: 1 };
            writeRow(
              "dsh_a_source_bindings",
              { binding_id: bindingId },
              {
                source_key: dshASourceKey("github", binding.authScope),
                revision: 1,
              },
              b,
            );
            recordBindingRevision(b);
          }
          const value = {
            schemaVersion: 1,
            scopeId: row.scope_id,
            revision: 1,
            configuration,
            configurationHash: dshAHash(configuration),
            userIntentHash: stored.userIntentHash,
          };
          authorityWrite(
            "dsh_a_source_configurations",
            { binding_id: bindingId, revision: 1 },
            {
              scope_id: row.scope_id,
              configuration_hash: value.configurationHash,
            },
            value,
          );
          authorityWrite(
            "dsh_a_source_configuration_heads",
            { binding_id: bindingId },
            { revision: 1 },
            { schemaVersion: 1, bindingId, revision: 1 },
          );
          const identity = {
            kind: "sourceBinding",
            tenantId: view.tenantId,
            workspaceId: view.workspaceId,
            provider: "github",
            repositoryId: view.repository.repositoryId,
            sourceBindingId: bindingId,
          };
          const scopeKey = dshSourceScopeKey(scope, identity),
            controlId = dshSourceModeId(scopeKey),
            operationId = dshAHash([
              "dsh-a-connect-source-mode-v1",
              row.scope_id,
              view.setupId,
              bindingId,
            ]);
          if (
            get(
              "SELECT control_id FROM dsh_a_control_heads WHERE scope_id=? AND control_id=?",
              [row.scope_id, controlId],
            )
          )
            aFail("DSH_A_SOURCE_MODE_CONFLICT");
          const head = {
            schemaVersion: 1,
            controlId,
            scopeKey,
            identity,
            recordKind: "policy",
            axis: "mode",
            epoch: 1,
            revision: 1,
            operationId,
            value: { mode: "observe" },
          };
          const canonicalHash = dshAHash(head),
            operation = {
              schemaVersion: 1,
              operationId,
              controlId,
              scopeKey,
              recordKind: "policy",
              axis: "mode",
              targetEpoch: 1,
              previousRevision: 0,
              canonicalHash,
              domainsHash: dshAHash([]),
              semanticKey: operationId,
              head,
            };
          authorityWrite(
            "dsh_a_control_operations",
            { scope_id: row.scope_id, operation_id: operationId },
            {
              control_id: controlId,
              scope_key: scopeKey,
              record_kind: "policy",
              axis_or_leaf: "mode",
              target_epoch: 1,
              previous_revision: 0,
              canonical_hash: canonicalHash,
              domains_hash: operation.domainsHash,
              semantic_key: operationId,
            },
            operation,
          );
          authorityWrite(
            "dsh_a_control_heads",
            { scope_id: row.scope_id, control_id: controlId },
            {
              scope_key: scopeKey,
              record_kind: "policy",
              axis_or_leaf: "mode",
              epoch: 1,
              revision: 1,
              operation_id: operationId,
            },
            head,
          );
          controlTargets(row.scope_id, head);
          return { ok: true, bindingId, configurationRevision: 1 };
        },
        true,
        session,
      );
    },
  };
}
