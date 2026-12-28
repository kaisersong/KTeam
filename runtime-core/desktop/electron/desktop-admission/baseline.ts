import { readBrokerBaselineReceipt } from '../../../src/runtime/multi-agent/dsh-broker-control-data.js';
import { dshMandateIssuerEpoch } from '../../../src/runtime/multi-agent/dsh-admission-authority-data.js';
import { hashA2Data } from '../../../src/runtime/admission/hash.js';
import { parseDshEgressPolicy } from '../../../src/runtime/multi-agent/dsh-egress-policy-data.js';
import { parseMandateProjection } from '../../../src/runtime/admission/parse.js';
import {
  validateGithubSourceRelations, type GithubSourceStorageRow,
} from '../../../src/runtime/multi-agent/dsh-github-source-storage.js';
import {
  parseDshSourceConfiguration, dshSourceScopeIdentity, dshSourceScopeKey, dshSourceModeId,
  dshSourceReadScopes,
} from '../../../src/runtime/multi-agent/dsh-source-configuration.js';
import { dshAJson, dshAHash, type DshARecord } from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aPush, aInteger, aFail } from './intrinsics.js';
import type { AdmissionRuntime } from '../desktop-multi-agent-store.js';
import type { AdmissionRecords } from './records.js';
import type { AuthorityRecords } from './authority.js';

type Dependencies = Pick<
  AdmissionRuntime & AdmissionRecords & AuthorityRecords,
  | 'budgetBinding' | 'invokeSource' | 'get' | 'all' | 'readData' | 'capturedGithubRow'
  | 'authorityBody'
>;

export function createAdmissionBaseline({
  budgetBinding, invokeSource, get, all, readData, capturedGithubRow, authorityBody,
}: Dependencies) {
  function budgetMandateEpoch(
    scopeId: unknown,
    mandateId: unknown,
    requestedRevision: unknown,
    issuerEpoch: unknown,
  ) {
    if (
      typeof mandateId !== "string" ||
      !mandateId ||
      !aInteger(requestedRevision) ||
      aNumber(requestedRevision) < 1
    )
      aFail("DSH_A_MANDATE_REQUIRED");
    const head = get(
      "SELECT * FROM dsh_a_mandate_heads WHERE scope_id=? AND mandate_id=?",
      [scopeId, mandateId],
    );
    if (!head) {
      if (requestedRevision !== 1) aFail("DSH_A_MANDATE_CAS_CONFLICT");
      return {
        authorizationEpoch: aNumber(issuerEpoch),
        headRevision: 0,
        publishedMandateRevision: null,
      };
    }
    const accepted = authorityBody(
      "dsh_a_mandates",
      get(
        "SELECT * FROM dsh_a_mandates WHERE scope_id=? AND mandate_id=? AND mandate_revision=?",
        [scopeId, mandateId, head.mandate_revision],
      )!,
    );
    const document = parseMandateProjection(accepted.projection).document;
    if (
      requestedRevision !== document.revision &&
      requestedRevision !== document.revision + 1
    )
      aFail("DSH_A_MANDATE_CAS_CONFLICT");
    if (
      requestedRevision === document.revision &&
      dshMandateIssuerEpoch(accepted) !== issuerEpoch
    )
      aFail("DSH_A_MANDATE_SCOPE");
    return {
      authorizationEpoch:
        document.authorizationEpoch +
        (requestedRevision === document.revision ? 0 : 1),
      headRevision: aNumber(head.revision),
      publishedMandateRevision: document.revision,
    };
  }
  /** One original SQL cut of the fixed five prefixes, twenty policies and four
   * real leaves. This reads accepted controls; no command may supply a subset. */

  function currentAdmissionBaseline(
    sourceBindingId: string,
    mandateId: string,
    metadataOnly = false,
  ) {
    const configurationRow = get(
      "SELECT c.* FROM dsh_a_source_configurations c JOIN dsh_a_source_configuration_heads h ON h.binding_id=c.binding_id AND h.revision=c.revision WHERE c.binding_id=?",
      [sourceBindingId],
    );
    if (!configurationRow) aFail("DSH_A_SOURCE_CONFIG_REQUIRED");
    const configuration = parseDshSourceConfiguration(
      authorityBody("dsh_a_source_configurations", configurationRow)
        .configuration,
    );
    const sourceBinding = readData(
      "dsh_a_source_bindings",
      "binding_id",
      sourceBindingId,
    );
    if (
      !sourceBinding ||
      (!metadataOnly && sourceBinding.status !== "active") ||
      dshAJson(sourceBinding.binding) !== dshAJson(configuration.binding)
    )
      aFail("DSH_A_SOURCE_BINDING_CLOSED");
    const domainRow = get("SELECT * FROM dsh_a_domains WHERE scope_id=?", [
      configurationRow.scope_id,
    ]);
    if (!domainRow) aFail("DSH_A_DOMAIN_REQUIRED");
    const domain = authorityBody("dsh_a_domains", domainRow),
      scope = domain.storageScope as DshARecord;
    const mandateRow = get(
      "SELECT m.* FROM dsh_a_mandates m JOIN dsh_a_mandate_heads h ON h.scope_id=m.scope_id AND h.mandate_id=m.mandate_id AND h.mandate_revision=m.mandate_revision WHERE m.scope_id=? AND m.mandate_id=?",
      [domainRow.scope_id, mandateId],
    );
    if (!mandateRow) aFail("DSH_A_MANDATE_REQUIRED");
    const storedMandate = authorityBody("dsh_a_mandates", mandateRow),
      projection = parseMandateProjection(storedMandate.projection),
      mandate = projection.document;
    if (
      mandate.sourceBindingId !== sourceBindingId ||
      (!metadataOnly &&
        (mandate.status !== "active" ||
          dshMandateIssuerEpoch(storedMandate) !== domain.authorityEpoch))
    )
      aFail("DSH_A_MANDATE_CLOSED");
    const identities: DshARecord[] = [];
    const sourceScopes = dshSourceReadScopes(scope, configuration);
    for (let i = 0; i < sourceScopes.length; i++)
      aPush(identities, sourceScopes[i]!.identity as DshARecord);
    const auth = (configuration.binding as DshARecord).authScope as DshARecord;
    aPush(
      identities,
      dshSourceScopeIdentity({
        kind: "mandate",
        tenantId: auth.tenantId,
        workspaceId: auth.workspaceId,
        provider: "github",
        repositoryId: auth.repositoryId,
        sourceBindingId,
        mandateId,
      }),
    );
    const heads: DshARecord[] = [],
      modeRefs: DshARecord[] = [],
      modes: DshARecord[] = [],
      policies: DshARecord[] = [],
      leaves: DshARecord[] = [];
    const axes = ["mandate", "egress", "privacy", "readonly"];
    const readHead = (id: string) => {
      const row = get(
        "SELECT * FROM dsh_a_control_heads WHERE scope_id=? AND control_id=?",
        [domainRow.scope_id, id],
      );
      if (!row) aFail("DSH_A_BASELINE_UNCONFIRMED");
      const value = authorityBody("dsh_a_control_heads", row);
      if (
        value.controlId !== id ||
        value.epoch !== row.epoch ||
        value.revision !== row.revision ||
        value.operationId !== row.operation_id
      )
        aFail("DSH_A_AUTHORITY_CONFLICT");
      aPush(heads, value);
      return value;
    };
    for (let i = 0; i < identities.length; i++) {
      const identity = identities[i]!,
        scopeKey = dshSourceScopeKey(scope, identity),
        mode = readHead(dshSourceModeId(scopeKey));
      if (
        mode.recordKind !== "policy" ||
        mode.axis !== "mode" ||
        mode.scopeKey !== scopeKey ||
        dshAJson(mode.identity) !== dshAJson(identity)
      )
        aFail("DSH_A_AUTHORITY_CONFLICT");
      if (!metadataOnly && (mode.value as DshARecord).mode === "off")
        aFail("DSH_A_MODE_OFF");
      aPush(modes, mode);
      aPush(modeRefs, { scopeKey, epoch: mode.epoch });
      for (let j = 0; j < axes.length; j++) {
        const axis = axes[j]!,
          id = "dsh-policy:" + dshAHash(["dsh-policy-v1", scopeKey, axis]),
          policy = readHead(id);
        if (
          policy.recordKind !== "policy" ||
          policy.axis !== axis ||
          policy.scopeKey !== scopeKey ||
          dshAJson(policy.identity) !== dshAJson(identity)
        )
          aFail("DSH_A_AUTHORITY_CONFLICT");
        if (!metadataOnly && (policy.value as DshARecord).allowed !== true)
          aFail("DSH_A_SCOPE_POLICY_DENIED");
        aPush(policies, policy);
      }
    }
    const leafKinds = ["source_auth", "mandate", "egress", "readonly"];
    for (let i = 0; i < leafKinds.length; i++) {
      const kind = leafKinds[i]!,
        leafScope = dshSourceScopeKey(scope, identities[i === 0 ? 3 : 4]),
        leaf = readHead(
          "dsh-leaf:" +
            dshAHash(["dsh-authorization-leaf-v1", leafScope, kind]),
        );
      if (
        leaf.recordKind !== "leaf" ||
        leaf.axis !== kind ||
        leaf.scopeKey !== leafScope
      )
        aFail("DSH_A_AUTHORITY_CONFLICT");
      aPush(leaves, leaf);
    }
    if (dshAJson(leaves[1]!.value) !== dshAJson(mandate))
      aFail("DSH_A_MANDATE_CONFLICT");
    const egress = parseDshEgressPolicy(leaves[2]!.value);
    if (
      !metadataOnly &&
      (!egress.enabled || egress.policyRef !== mandate.dataEgressPolicyRef)
    )
      aFail("DSH_A_EGRESS_REQUIRED");
    let workOwner = false,brokerOwner=false,
      baselineConfirmed = true;
    for (let i = 0; i < mandate.ownerDomains.length; i++) {
      const expected = mandate.ownerDomains[i]!,
        actual = get(
          "SELECT * FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",
          [domainRow.scope_id, expected.domainId],
        );
      if (!actual || actual.owner_kind !== expected.kind)
        aFail("DSH_A_BASELINE_UNCONFIRMED");
      const registered=authorityBody("dsh_a_owner_domains", actual);
      if (expected.kind === "work") workOwner = true;
      if(expected.kind==="active_pointer"&&registered.writerProfile==="broker_dsh_control_v1"){
        const baseline=readBrokerBaselineReceipt(registered.brokerBaseline),authority=baseline.authority as DshARecord;
        if(authority.authorityId!==domainRow.authority_id||authority.authorityEpoch!==domainRow.authority_epoch)aFail("DSH_A_BROKER_REBASELINE_REQUIRED");brokerOwner=true;
      }
      for (let j = 0; j < heads.length; j++) {
        const head = heads[j]!,
          target = get(
            "SELECT * FROM dsh_a_control_targets WHERE scope_id=? AND operation_id=? AND owner_domain=?",
            [domainRow.scope_id, head.operationId, expected.domainId],
          ),
          receipt = get(
            "SELECT * FROM dsh_a_control_domain_receipts WHERE scope_id=? AND operation_id=? AND owner_domain=?",
            [domainRow.scope_id, head.operationId, expected.domainId],
          );
        if (!target || !receipt) {
          if (!metadataOnly) aFail("DSH_A_BASELINE_UNCONFIRMED");
          baselineConfirmed = false;
          continue;
        }
        const targetData = authorityBody("dsh_a_control_targets", target),
          receiptData = authorityBody("dsh_a_control_domain_receipts", receipt);
        if (
          targetData.controlId !== head.controlId ||
          targetData.epoch !== head.epoch ||
          receiptData.controlId !== head.controlId ||
          receiptData.epoch !== head.epoch ||
          receiptData.canonicalHash !== targetData.canonicalHash ||
          (registered.writerProfile==="broker_dsh_control_v1"&&(receiptData.kind!=="original_broker_control_receipt"||receiptData.brokerCurrentAtObservation!==true))
        )
          aFail("DSH_A_AUTHORITY_CONFLICT");
      }
    }
    if (!workOwner) {
      if (!metadataOnly) aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
      baselineConfirmed = false;
    }
    if(!brokerOwner){if(!metadataOnly)aFail("DSH_A_BROKER_DOMAIN_REQUIRED");baselineConfirmed=false;}
    const member = get(
      "SELECT * FROM dsh_a_budget_account_memberships WHERE scope_id=? AND account_id=? AND mandate_id=?",
      [domainRow.scope_id, mandate.budgetRef, mandateId],
    );
    if (
      !budgetBinding ||
      !member ||
      member.owner_id !== budgetBinding.binding.ownerId ||
      member.unit_profile !== "dsh_budget_usd_micros_v1"
    )
      aFail("DSH_A_BUDGET_BINDING_REQUIRED");
    if (!metadataOnly)
      invokeSource(budgetBinding.binding.assertCurrent, undefined, [], true);
    return {
      configurationRow,
      configuration,
      sourceBinding,
      domainRow,
      domain,
      scope,
      projection,
      mandate,
      identities,
      heads,
      modes,
      policies,
      leaves,
      egress,
      prefixModeHash: hashA2Data(modeRefs),
      baselineConfirmed,
    };
  }

  function storedSourceScan(snapshotRef: string) {
    const snapshotRow = get(
      "SELECT * FROM dsh_a_source_snapshots WHERE snapshot_id=?",
      [snapshotRef],
    );
    if (!snapshotRow) aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
    const snapshot = capturedGithubRow("dsh_a_source_snapshots", snapshotRow);
    const sourceRead = get(
      "SELECT * FROM dsh_a_source_reads WHERE attempt_id=?",
      [snapshot.data.readAttemptId],
    );
    if (!sourceRead) aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
    const read = capturedGithubRow("dsh_a_source_reads", sourceRead);
    const scanRow = get("SELECT * FROM dsh_a_source_scans WHERE scan_id=?", [
      read.data.scanId,
    ]);
    if (!scanRow) aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
    const scan = capturedGithubRow("dsh_a_source_scans", scanRow),
      setRow = get("SELECT * FROM dsh_a_source_read_sets WHERE read_set_id=?", [
        scan.data.readSetId,
      ]);
    if (!setRow) aFail("DSH_A_SOURCE_CONTENT_REQUIRED");
    const selected = capturedGithubRow("dsh_a_source_read_sets", setRow),
      reads: GithubSourceStorageRow[] = [],
      snapshots: GithubSourceStorageRow[] = [];
    const readRows = all(
      "SELECT * FROM dsh_a_source_reads WHERE scan_id=? ORDER BY rowid",
      [read.data.scanId],
    );
    for (let i = 0; i < readRows.length; i++)
      aPush(reads, capturedGithubRow("dsh_a_source_reads", readRows[i]!));
    const snapshotRows = all(
      "SELECT s.* FROM dsh_a_source_snapshots s JOIN dsh_a_source_reads r ON r.attempt_id=s.read_attempt_id WHERE r.scan_id=? ORDER BY s.rowid",
      [read.data.scanId],
    );
    for (let i = 0; i < snapshotRows.length; i++)
      aPush(
        snapshots,
        capturedGithubRow("dsh_a_source_snapshots", snapshotRows[i]!),
      );
    return validateGithubSourceRelations({
      scan,
      reads,
      snapshots,
      readSet: selected,
      checkpoint: null,
      imports: [],
      observations: [],
    });
  }

  return { budgetMandateEpoch, currentAdmissionBaseline, storedSourceScan };
}

export type AdmissionBaseline = ReturnType<typeof createAdmissionBaseline>;
