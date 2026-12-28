import {
  parseDshSourceConfiguration, dshSourceScopeKey, dshSourceModeId, dshSourceReadScopes,
} from '../../../src/runtime/multi-agent/dsh-source-configuration.js';
import {
  readOriginalMainDshBootstrapAuthority, readOriginalDshAdmissionReferences,
} from '../main-dsh-bootstrap-authority.js';
import { readOriginalMainDshControl } from '../main-dsh-control-source.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import {
  dshAJson, dshAHash, dshAFields, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aApply, aFreeze, aJsonParse, aPush, aWG, aFreezeData, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';
import type { DshClaimedCommandView } from './contracts.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'userSource' | 'userResolve' | 'commandClaims' | 'currentSourceRevision'
  | 'checkGuard' | 'extendGuard' | 'pureLocal' | 'local' | 'invokeSource' | 'get'
  | 'requireProfile' | 'readData' | 'body'
>;

export function createSourceViews({
  owner, source, userSource, userResolve, commandClaims, currentSourceRevision, checkGuard, extendGuard,
  pureLocal, local, invokeSource, get, requireProfile, readData, body,
}: Dependencies) {
  return {
    readClaimedCommand(realm: unknown, claim: object): DshClaimedCommandView {
      const entry = aApply(aWG, commandClaims, [claim]) as
        | { realm: unknown; view: DshClaimedCommandView }
        | undefined;
      if (!entry || entry.realm !== realm)
        aFail("DSH_A_ORIGINAL_COMMAND_CLAIM_REQUIRED");
      entry.view.assertCurrent();
      entry.view.assertLocal();
      return entry.view;
    },
    readGithubAuthority(
      realm: unknown,
      proof: object,
      purpose: "source_binding" | "source_setup",
    ) {
      if (purpose !== "source_binding" && purpose !== "source_setup")
        aFail("DSH_A_GITHUB_PURPOSE_REQUIRED");
      const wirePurpose =
        purpose === "source_binding"
          ? "github_source_read"
          : "github_source_setup";
      let nativeLocal: (() => void) | undefined,
        userLocal: (() => void) | undefined;
      const read = () =>
        body(
          proof,
          wirePurpose,
          { requestSource: "scheduler", bootstrapAuthority: realm },
          (data) => {
            requireProfile();
            const qualification = invokeSource(
              readOriginalMainDshBootstrapAuthority,
              undefined,
              [realm, owner, source],
            ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
            nativeLocal = qualification.assertLocal;
            let scopeId: string,
              configuration: DshARecord,
              configurationRevision: number,
              domain: DshARecord;
            let bindingRow: DshARecord | undefined;
            if (purpose === "source_setup") {
              dshAFields(data, [
                "setupId",
                "bodyHash",
                "candidateRepository",
                "expectedConfigurationRevision",
              ]);
              const refs = invokeSource(
                readOriginalDshAdmissionReferences,
                undefined,
                [realm, proof, wirePurpose],
              ) as { userControlProof?: object };
              if (!refs.userControlProof || !userSource || !userResolve)
                aFail("DSH_A_USER_AUTHORITY_REQUIRED");
              const user = invokeSource(readOriginalMainDshControl, undefined, [
                userSource,
                refs.userControlProof,
                owner,
                "policy_control",
                data.bodyHash,
              ]) as ReturnType<typeof readOriginalMainDshControl>;
              userLocal = user.assertLocal;
              const userRaw = invokeSource(userResolve, userSource, [
                refs.userControlProof,
                "policy_control",
              ]) as { data: unknown; assertCurrent: () => void };
              const intent = captureIpcData(userRaw.data) as DshARecord;
              dshAFields(intent, ["control", "expectedRevision"]);
              dshAFields(intent.control, ["kind", "setup"]);
              if (
                intent.control.kind !== "source_setup" ||
                ((intent.control as DshARecord).setup as DshARecord).setupId !==
                  data.setupId ||
                dshAJson(
                  ((intent.control as DshARecord).setup as DshARecord)
                    .candidateRepository,
                ) !== dshAJson(data.candidateRepository)
              )
                aFail("DSH_A_SOURCE_SETUP_INTENT_REQUIRED");
              extendGuard(() => {
                invokeSource(user.assertCurrent, undefined, [], true);
                invokeSource(user.assertLocal, undefined, [], true);
                invokeSource(qualification.assertLocal, undefined, [], true);
                local();
              });
              checkGuard();
              const row = get(
                "SELECT * FROM dsh_a_source_setups WHERE setup_id=?",
                [data.setupId],
              );
              if (!row || row.revision !== data.expectedConfigurationRevision)
                aFail("DSH_A_SOURCE_CONFIG_STALE");
              const stored = captureIpcData(
                aJsonParse(row.data_json as string),
              ) as DshARecord;
              if (
                row.body_hash !==
                  dshAHash([
                    "dsh-a-authority-row-v1",
                    "dsh_a_source_setups",
                    stored,
                  ]) ||
                dshAJson(
                  (stored.configuration as DshARecord).candidateRepository,
                ) !== dshAJson(data.candidateRepository)
              )
                aFail("DSH_A_SOURCE_CONFIG_CONFLICT");
              scopeId = row.scope_id as string;
              configuration = stored.configuration as DshARecord;
              configurationRevision = row.revision as number;
              const domainRow = get(
                "SELECT * FROM dsh_a_domains WHERE scope_id=?",
                [scopeId],
              );
              if (
                !domainRow ||
                domainRow.profile_id !== user.storageScope.profileId ||
                domainRow.workspace_id !== user.storageScope.workspaceId ||
                domainRow.principal_id !== user.principalId
              )
                aFail("DSH_A_SOURCE_CONFIG_SCOPE");
              domain = captureIpcData(
                aJsonParse(domainRow.data_json as string),
              ) as DshARecord;
            } else {
              dshAFields(data, ["bindingId", "configurationRevision"]);
              const head = get(
                "SELECT revision FROM dsh_a_source_configuration_heads WHERE binding_id=?",
                [data.bindingId],
              );
              if (!head || head.revision !== data.configurationRevision)
                aFail("DSH_A_SOURCE_CONFIG_STALE");
              const row = get(
                "SELECT * FROM dsh_a_source_configurations WHERE binding_id=? AND revision=?",
                [data.bindingId, head.revision],
              );
              if (!row) aFail("DSH_A_SOURCE_CONFIG_REQUIRED");
              const stored = captureIpcData(
                aJsonParse(row.data_json as string),
              ) as DshARecord;
              if (
                row.body_hash !==
                dshAHash([
                  "dsh-a-authority-row-v1",
                  "dsh_a_source_configurations",
                  stored,
                ])
              )
                aFail("DSH_A_SOURCE_CONFIG_CONFLICT");
              scopeId = row.scope_id as string;
              configuration = parseDshSourceConfiguration(stored.configuration);
              configurationRevision = head.revision as number;
              bindingRow = readData(
                "dsh_a_source_bindings",
                "binding_id",
                data.bindingId as string,
              );
              if (
                !bindingRow ||
                bindingRow.status !== "active" ||
                dshAJson(bindingRow.binding) !== dshAJson(configuration.binding)
              )
                aFail("DSH_A_SOURCE_BINDING_CLOSED");
              const domainRow = get(
                "SELECT * FROM dsh_a_domains WHERE scope_id=?",
                [scopeId],
              );
              if (!domainRow) aFail("DSH_A_DOMAIN_REQUIRED");
              domain = captureIpcData(
                aJsonParse(domainRow.data_json as string),
              ) as DshARecord;
            }
            if (configuration.mode === "off") aFail("DSH_A_SOURCE_DISABLED");
            const scope = domain.storageScope as DshARecord;
            const identities =
              purpose === "source_binding"
                ? dshSourceReadScopes(scope, configuration)
                : [
                    {
                      identity: { kind: "global" },
                      scopeKey: dshSourceScopeKey(scope, { kind: "global" }),
                    },
                    {
                      identity: {
                        kind: "tenant",
                        tenantId: configuration.tenantId,
                      },
                      scopeKey: dshSourceScopeKey(scope, {
                        kind: "tenant",
                        tenantId: configuration.tenantId,
                      }),
                    },
                    {
                      identity: {
                        kind: "workspace",
                        tenantId: configuration.tenantId,
                        workspaceId: scope.workspaceId,
                      },
                      scopeKey: dshSourceScopeKey(scope, {
                        kind: "workspace",
                        tenantId: configuration.tenantId,
                        workspaceId: scope.workspaceId,
                      }),
                    },
                  ];
            const guards: DshARecord[] = [],
              revisions: DshARecord[] = [];
            let mode = configuration.mode;
            for (let i = 0; i < identities.length; i++) {
              const identity = identities[i]!,
                controlId = dshSourceModeId(identity.scopeKey as string);
              const row = get(
                "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND control_id=?",
                [scopeId, controlId],
              );
              if (!row) aFail("DSH_A_SOURCE_BASELINE_UNCONFIRMED");
              const value = captureIpcData(
                aJsonParse(row.data_json as string),
              ) as DshARecord;
              if (
                row.body_hash !==
                  dshAHash([
                    "dsh-a-authority-row-v1",
                    "dsh_a_control_heads",
                    value,
                  ]) ||
                value.scopeKey !== identity.scopeKey ||
                value.axis !== "mode" ||
                value.epoch !== row.epoch ||
                value.revision !== row.revision
              )
                aFail("DSH_A_SOURCE_BASELINE_CONFLICT");
              if ((value.value as DshARecord).mode === "off")
                aFail("DSH_A_SOURCE_DISABLED");
              if ((value.value as DshARecord).mode === "observe")
                mode = "observe";
              aPush(guards, {
                scopeKey: identity.scopeKey,
                epoch: value.epoch,
              });
              aPush(revisions, {
                scopeKey: identity.scopeKey,
                epoch: value.epoch,
                revision: value.revision,
              });
            }
            checkGuard();
            invokeSource(qualification.assertLocal, undefined, [], true);
            const common = {
              schemaVersion: 1,
              kind: purpose,
              profileId: scope.profileId,
              workspaceId: scope.workspaceId,
              tenantId:
                purpose === "source_setup"
                  ? configuration.tenantId
                  : (
                      (configuration.binding as DshARecord)
                        .authScope as DshARecord
                    ).tenantId,
              accountId: configuration.accountId,
              mode,
              configurationRevision,
              prefixModeGuardsHash: dshAHash(guards),
              guardRevisions: revisions,
              minimumIntervalMs: configuration.minimumIntervalMs,
            };
            if (purpose === "source_setup")
              return {
                ...common,
                setupId: configuration.setupId,
                candidateRepository: configuration.candidateRepository,
              };
            const binding = configuration.binding as DshARecord,
              auth = binding.authScope as DshARecord;
            return {
              ...common,
              selection: configuration.selection,
              candidateIssueRefs: configuration.issueRefs,
              verifiedIssueRefs: [],
              authScope: auth,
              sourceBindingId: binding.bindingId,
              credentialEpoch: auth.credentialEpoch,
              providerAccountId: auth.providerAccountId,
              repository: configuration.repository,
              sourceBindingRevision: bindingRow!.revision,
              sourceBindingVersion: binding.sourceBindingVersion,
              actorMappingVersion: binding.roleMappingVersion,
              provenanceVersion: binding.provenanceVersion,
            };
          },
          "snapshot",
        ) as DshARecord;
      const data = aFreezeData(read()),
        revision = currentSourceRevision();
      const assertLocal = () => {
        pureLocal();
        nativeLocal?.();
        if (userLocal) invokeSource(userLocal, undefined, [], true);
        if (currentSourceRevision() !== revision)
          aFail("DSH_A_SOURCE_AUTHORITY_STALE");
      };
      const assertCurrent = () => {
        assertLocal();
        const current = read();
        if (dshAJson(current) !== dshAJson(data))
          aFail("DSH_A_SOURCE_AUTHORITY_STALE");
        assertLocal();
      };
      return aFreeze({ ...data, assertCurrent, assertLocal });
    },
  };
}
