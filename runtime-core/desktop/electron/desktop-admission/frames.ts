import {
  readOriginalMainDshBrokerReply, type OriginalMainDshBrokerReply,
} from '../main-dsh-broker-control-source.js';
import { readOriginalKSwarmDshReply } from '../kswarm-service.js';
import type { KSwarmDshReplyView } from '../../../src/runtime/conversation-activity/owned-kswarm-business.js';
import { readOriginalGithubSourceScan } from '../dsh-github-source-scan.js';
import { readOriginalGithubSourceSetupResult } from '../dsh-github-source-session.js';
import { readOriginalDshBudgetObservation } from '../harness-optimization-service.js';
import {
  readOriginalMainDshBootstrapAuthority, readOriginalDshAdmissionReferences,
} from '../main-dsh-bootstrap-authority.js';
import { readOriginalMainDshControl } from '../main-dsh-control-source.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import { dshAHash, dshAFields, type DshARecord } from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aApply, aDescriptor, aDescriptors, aOwn, aKeys, aCharCode, aSync, aFail } from './intrinsics.js';
import type { AdmissionRuntime } from '../desktop-multi-agent-store.js';

type FrameSources = Pick<
  AdmissionRuntime,
  | 'owner' | 'source' | 'userSource' | 'budgetBinding' | 'ownerBinding' | 'userResolve'
  | 'retain' | 'pureLocal' | 'local' | 'invokeSource'
> & {
  resolve: Function | undefined;
  hasSourceFault(): boolean;
  retainedCount(): number;
  rejectSource(): void;
  inventory(value: unknown): void;
};

export function createFrameReader({
  owner, source, userSource, budgetBinding, ownerBinding, resolve, userResolve,
  hasSourceFault, retainedCount, rejectSource, retain, inventory, pureLocal, local,
  invokeSource,
}: FrameSources) {
  return function open(
    frame: object,
    purpose: string,
    ctx: unknown,
    setupSession?: unknown,
  ) {
    if (purpose === "control_receipt" || purpose === "owner_reconcile") {
      dshAFields(ctx, ["requestSource"]);
      if (ctx.requestSource !== "scheduler" || !ownerBinding)
        aFail("DSH_A_OWNER_BINDING_REQUIRED");
      const qualification = invokeSource(
        readOriginalMainDshBootstrapAuthority,
        undefined,
        [source, owner, source],
      ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
      const refs = invokeSource(readOriginalDshAdmissionReferences, undefined, [
        source,
        frame,
        purpose,
      ]) as { ownerObservation?: object };
      if (!refs.ownerObservation) aFail("DSH_A_OWNER_REPLY_REQUIRED");
      const view = invokeSource(readOriginalKSwarmDshReply, undefined, [
        ownerBinding.service,
        ownerBinding.admission,
        refs.ownerObservation,
      ]) as KSwarmDshReplyView;
      const raw = invokeSource(resolve!, source, [frame, purpose]) as {
        data: unknown;
        assertCurrent: Function;
      };
      const current = () => {
        invokeSource(qualification.assertCurrent, undefined, [], true);
        invokeSource(view.assertKnown, undefined, [], true);
        invokeSource(qualification.assertLocal, undefined, [], true);
        pureLocal();
      };
      // First snapshot may reserve a wait even while the known original reply
      // root is finishing. The writing phase calls the full fate guard.
      return {
        data: { request: captureIpcData(raw.data), reply: view },
        current: () => {
          invokeSource(qualification.assertCurrent, undefined, [], true);
          invokeSource(qualification.assertLocal, undefined, [], true);
          pureLocal();
        },
        userView: undefined,
        settledCurrent: current,
      };
    }
    if ((purpose === "register_broker_owner" || purpose === "broker_control_receipt")) {
      dshAFields(ctx,["requestSource","bootstrapAuthority"]);if(ctx.requestSource!=="scheduler")aFail("DSH_A_OWNER_BINDING_REQUIRED");
      const qualification=invokeSource(readOriginalMainDshBootstrapAuthority,undefined,[ctx.bootstrapAuthority,owner,source]) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
      const view=invokeSource(readOriginalMainDshBrokerReply,undefined,[frame,ctx.bootstrapAuthority,owner,source]) as OriginalMainDshBrokerReply;
      const current=()=>{invokeSource(qualification.assertCurrent,undefined,[],true);invokeSource(view.assertCurrent,undefined,[],true);invokeSource(view.assertKnown,undefined,[],true);invokeSource(qualification.assertLocal,undefined,[],true);local();};current();return {data:view,current,userView:undefined};
    }
    if (purpose === "register_owner") {
      dshAFields(ctx, ["requestSource", "bootstrapAuthority"]);
      if (ctx.requestSource !== "scheduler" || !ownerBinding)
        aFail("DSH_A_OWNER_BINDING_REQUIRED");
      const qualification = invokeSource(
        readOriginalMainDshBootstrapAuthority,
        undefined,
        [ctx.bootstrapAuthority, owner, source],
      ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
      const view = invokeSource(readOriginalKSwarmDshReply, undefined, [
        ownerBinding.service,
        ownerBinding.admission,
        frame,
      ]) as KSwarmDshReplyView;
      const current = () => {
        invokeSource(qualification.assertCurrent, undefined, [], true);
        invokeSource(view.assertCurrent, undefined, [], true);
        invokeSource(view.assertKnown, undefined, [], true);
        invokeSource(qualification.assertLocal, undefined, [], true);
        local();
      };
      current();
      return { data: view, current, userView: undefined };
    }
    if (purpose === "commit_source_scan") {
      dshAFields(ctx, ["requestSource", "bootstrapAuthority"]);
      if (ctx.requestSource !== "scheduler") aFail("DSH_A_SOURCE_REQUIRED");
      const qualification = invokeSource(
        readOriginalMainDshBootstrapAuthority,
        undefined,
        [ctx.bootstrapAuthority, owner, source],
      ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
      const value = invokeSource(readOriginalGithubSourceScan, undefined, [
        setupSession,
        frame,
        ctx.bootstrapAuthority,
        owner,
        source,
      ]) as ReturnType<typeof readOriginalGithubSourceScan>;
      if (
        value.qualification !== "budget_qualified" ||
        !value.authority ||
        !value.requestProof
      )
        aFail("DSH_A_SOURCE_SCAN_AUTHORITY_REQUIRED");
      const current = () => {
        invokeSource(qualification.assertCurrent, undefined, [], true);
        invokeSource(value.assertCurrent, undefined, [], true);
        invokeSource(value.authority!.assertLocal, undefined, [], true);
        invokeSource(qualification.assertLocal, undefined, [], true);
        local();
      };
      current();
      return { data: value, current, userView: undefined };
    }
    if (purpose === "commit_source_setup") {
      dshAFields(ctx, ["requestSource", "bootstrapAuthority"]);
      if (ctx.requestSource !== "scheduler") aFail("DSH_A_SOURCE_REQUIRED");
      const qualification = invokeSource(
        readOriginalMainDshBootstrapAuthority,
        undefined,
        [ctx.bootstrapAuthority, owner, source],
      ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
      const value = invokeSource(
        readOriginalGithubSourceSetupResult,
        undefined,
        [setupSession, frame, ctx.bootstrapAuthority, owner, source],
      ) as ReturnType<typeof readOriginalGithubSourceSetupResult>;
      const current = () => {
        invokeSource(qualification.assertCurrent, undefined, [], true);
        invokeSource(value.assertCurrent, undefined, [], true);
        invokeSource(value.assertLocal, undefined, [], true);
        invokeSource(qualification.assertLocal, undefined, [], true);
        local();
      };
      current();
      return { data: value, current, userView: undefined };
    }
    if (
      purpose === "read_domain" ||
      purpose === "read_assessment" ||
      purpose === "read_budget_audience" ||
      purpose === "read_budget_settlement_audience" ||
      purpose === "read_draft_body" ||
      purpose === "read_window"
    ) {
      dshAFields(ctx, ["requestSource", "bootstrapAuthority"]);
      if (ctx.requestSource !== "scheduler") aFail("DSH_A_SOURCE_REQUIRED");
      const qualification = invokeSource(
        readOriginalMainDshBootstrapAuthority,
        undefined,
        [ctx.bootstrapAuthority, owner, source],
      ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
      const current = () => {
        invokeSource(qualification.assertCurrent, undefined, [], true);
        invokeSource(qualification.assertLocal, undefined, [], true);
        local();
      };
      if (purpose === "read_window") {
        dshAFields(frame, ["sourceBindingId", "mandateId"]);
        const data = captureIpcData(frame);
        if (
          typeof data.sourceBindingId !== "string" ||
          !data.sourceBindingId ||
          data.sourceBindingId.length > 256 ||
          typeof data.mandateId !== "string" ||
          !data.mandateId ||
          data.mandateId.length > 256
        )
          aFail("DSH_A_WINDOW_INVALID");
        current();
        return { data, current, userView: undefined };
      }
      if (purpose === "read_budget_audience") {
        dshAFields(frame, ["mandateId"]);
        const data = captureIpcData(frame);
        if (
          typeof data.mandateId !== "string" ||
          !data.mandateId ||
          data.mandateId.length > 256
        )
          aFail("DSH_A_MANDATE_REQUIRED");
        current();
        return { data, current, userView: undefined };
      }
      if (
        purpose === "read_budget_settlement_audience" ||
        purpose === "read_draft_body"
      ) {
        dshAFields(frame, ["commandId"]);
        const data = captureIpcData(frame);
        if (
          typeof data.commandId !== "string" ||
          !data.commandId ||
          data.commandId.length > 256
        )
          aFail("DSH_A_COMMAND_NOT_FOUND");
        current();
        return { data, current, userView: undefined };
      }
      if (purpose === "read_assessment") {
        current();
        dshAFields(frame, ["attemptId"]);
        const data = captureIpcData(frame);
        if (
          typeof data.attemptId !== "string" ||
          !data.attemptId ||
          data.attemptId.length > 256
        )
          aFail("DSH_A_ASSESSMENT_NOT_FOUND");
        return { data, current, userView: undefined };
      }
      current();
      dshAFields(frame, ["profileId", "workspaceId"]);
      const data = captureIpcData(frame);
      if (
        typeof data.profileId !== "string" ||
        typeof data.workspaceId !== "string" ||
        data.profileId.length !== 64 ||
        data.workspaceId.length !== 64
      )
        aFail("DSH_A_SCOPE_INVALID");
      const values = [data.profileId, data.workspaceId];
      for (let index = 0; index < values.length; index++) {
        const value = values[index]!;
        for (let i = 0; i < value.length; i++) {
          const code = aApply(aCharCode, value, [i]) as number;
          if (!((code >= 48 && code <= 57) || (code >= 97 && code <= 102)))
            aFail("DSH_A_SCOPE_INVALID");
        }
      }
      current();
      return { data, current, userView: undefined };
    }
    if (purpose === "pin_budget") {
      dshAFields(ctx, ["requestSource", "bootstrapAuthority"]);
      if (ctx.requestSource !== "scheduler" || !budgetBinding)
        aFail("DSH_A_BUDGET_BINDING_REQUIRED");
      const qualification = invokeSource(
        readOriginalMainDshBootstrapAuthority,
        undefined,
        [ctx.bootstrapAuthority, owner, source],
      ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
      const current = () => {
        invokeSource(qualification.assertCurrent, undefined, [], true);
        invokeSource(qualification.assertLocal, undefined, [], true);
        local();
      };
      current();
      invokeSource(budgetBinding.binding.assertCurrent, undefined, [], true);
      const value = invokeSource(readOriginalDshBudgetObservation, undefined, [
        budgetBinding.port,
        frame,
      ]);
      current();
      return { data: captureIpcData(value), current, userView: undefined };
    }
    const userControl =
      purpose === "enroll_authority" ||
      purpose === "mandate_control" ||
      purpose === "policy_control";
    const githubRead =
      purpose === "github_source_read" || purpose === "github_source_setup";
    dshAFields(
      ctx,
      userControl
        ? ["requestSource", "bodyHash", "bootstrapAuthority"]
        : githubRead
          ? ["requestSource", "bootstrapAuthority"]
          : ["requestSource"],
    );
    const githubQualification = githubRead
      ? (invokeSource(readOriginalMainDshBootstrapAuthority, undefined, [
          (ctx as DshARecord).bootstrapAuthority,
          owner,
          source,
        ]) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>)
      : undefined;
    if (userControl && ctx.requestSource !== "user")
      aFail("DSH_A_SOURCE_REQUIRED");
    if (purpose === "initialize" || purpose === "bind_source") {
      if (ctx.requestSource !== "user") aFail("DSH_A_SOURCE_REQUIRED");
    } else if (
      ctx.requestSource !== "user" &&
      ctx.requestSource !== "scheduler"
    )
      aFail("DSH_A_SOURCE_REQUIRED");
    const selectedSource = userControl ? userSource : source;
    const selectedResolve = userControl ? userResolve : resolve;
    if (!selectedResolve || !selectedSource) aFail("DSH_A_SOURCE_REQUIRED");
    local();
    if (hasSourceFault()) aFail("DSH_A_SOURCE_UNCONFIRMED");
    const userView = userControl
      ? (invokeSource(readOriginalMainDshControl, undefined, [
          selectedSource,
          frame,
          owner,
          purpose,
          ctx.bodyHash,
        ]) as ReturnType<typeof readOriginalMainDshControl>)
      : undefined;
    const raw = invokeSource(selectedResolve, selectedSource, [frame, purpose]),
      witness = retainedCount();
    const fields = aDescriptors(raw);
    const names = aKeys(fields);
    for (let i = 0; i < names.length; i++) {
      const key = names[i]!,
        row = aDescriptor(raw, key);
      if (!row || !aOwn(row, "value") || !row.enumerable) {
        retain(raw, "unknown");
        continue;
      }
      if (key !== "assertCurrent" || !aSync(row.value)) inventory(row.value);
    }
    if (retainedCount() !== witness) {
      rejectSource();
      aFail("DSH_A_SOURCE_UNCONFIRMED");
    }
    if (
      names.length !== 2 ||
      !aOwn(fields, "data") ||
      !aOwn(fields, "assertCurrent") ||
      !aOwn(fields.data!, "value") ||
      !aOwn(fields.assertCurrent!, "value") ||
      !aSync(fields.assertCurrent!.value)
    )
      aFail("DSH_A_SOURCE_INVALID");
    const current = () => {
      invokeSource(fields.assertCurrent!.value, undefined, [], true);
      if (userView) {
        if (userView.assertCurrent !== fields.assertCurrent!.value)
          invokeSource(userView.assertCurrent, undefined, [], true);
        invokeSource(userView.assertLocal, undefined, [], true);
      }
      if (githubQualification) {
        invokeSource(githubQualification.assertCurrent, undefined, [], true);
        invokeSource(githubQualification.assertLocal, undefined, [], true);
      }
      local();
    };
    current();
    if (purpose === "migrate_admission")
      dshAFields(fields.data!.value, [
        "schemaVersion",
        "expectedProfileDigest",
      ]);
    if (purpose === "read_basis")
      dshAFields(fields.data!.value, [
        "schemaVersion",
        "bindingId",
        "inputId",
        "proofVersion",
        "mandateId",
      ]);
    const captured = captureIpcData(fields.data!.value);
    if (
      userView &&
      dshAHash([
        "main_dsh_control_request_v1",
        purpose,
        userView.storageScope,
        userView.principalId,
        captured,
      ]) !== userView.bodyHash
    )
      aFail("DSH_A_USER_BODY_CONFLICT");
    return { data: captured as unknown, current, userView };
  };
}
