import {
  readOriginalMainDshBrokerReply, type OriginalMainDshBrokerReply,
} from '../main-dsh-broker-control-source.js';
import {
  readBrokerBaselineReceipt, readBrokerFenceReceipt, projectDshBrokerControlTarget,
  brokerAdmissionDigest,
} from '../../../src/runtime/multi-agent/dsh-broker-control-data.js';
import { readOriginalKSwarmDshReply } from '../kswarm-service.js';
import type { KSwarmDshReplyView } from '../../../src/runtime/conversation-activity/owned-kswarm-business.js';
import { captureIpcData } from '../ipc-data-snapshot.js';
import {
  dshAJson, dshAHash, dshAFields, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { assertStandardIpcPromise } from '../../../src/runtime/verification/native-ipc-promise.js';
import { aNumber, aApply, aPromise, aArray, aJsonParse, aInteger, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'budgetBinding' | 'ownerBinding' | 'pending' | 'wake' | 'retain'
  | 'local' | 'invokeSource' | 'get' | 'all' | 'requireProfile' | 'authorityWrite'
  | 'controlTargets' | 'authorityBody' | 'body'
>;

export function createBrokerControl({
  owner, source, budgetBinding, ownerBinding, pending, wake, retain, local, invokeSource, get,
  all, requireProfile, authorityWrite, controlTargets, authorityBody, body,
}: Dependencies) {
  return {
    async importBrokerControlReceipt(originalReply:object,context:unknown) {
      local();const invocation={};pending.add(invocation);
      try {
        dshAFields(context,["requestSource","bootstrapAuthority"]);if(context.requestSource!=="scheduler")aFail("DSH_A_OWNER_BINDING_REQUIRED");
        const view=invokeSource(readOriginalMainDshBrokerReply,undefined,[originalReply,context.bootstrapAuthority,owner,source]) as OriginalMainDshBrokerReply;
        const raw=aApply(view.waitKnown,undefined,[]);retain(raw,aPromise(raw)?"promise":"unknown");assertStandardIpcPromise(raw,"DSH_A_OWNER_REPLY_UNCONFIRMED");await raw;
        return body(originalReply,"broker_control_receipt",context,data=>{
          requireProfile();const accepted=data as OriginalMainDshBrokerReply,output=captureIpcData(accepted.output) as DshARecord;
          dshAFields(output,["ok","domain","visibility","receipt","current"]);if(accepted.operation!=="apply"&&accepted.operation!=="read"||output.ok!==true||typeof output.current!=="boolean")aFail("DSH_A_CONTROL_RECEIPT_REQUIRED");
          const broker=readBrokerFenceReceipt(output.receipt),request=broker.request as DshARecord;
          const domain=get("SELECT * FROM dsh_a_domains WHERE profile_id=? AND workspace_id=?",[accepted.scope.profileId,accepted.scope.workspaceId]);if(!domain)aFail("DSH_A_DOMAIN_REQUIRED");
          const targetRow=get("SELECT * FROM dsh_a_control_targets WHERE scope_id=? AND operation_id=? AND owner_domain=?",[domain.scope_id,broker.operationId,broker.domainId]);if(!targetRow)aFail("DSH_A_CONTROL_TARGET_REQUIRED");const target=authorityBody("dsh_a_control_targets",targetRow);
          const registered=get("SELECT * FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",[domain.scope_id,broker.domainId]);if(!registered)aFail("DSH_A_OWNER_DOMAIN_REQUIRED");const registration=authorityBody("dsh_a_owner_domains",registered),baseline=readBrokerBaselineReceipt(registration.brokerBaseline);
          const authority={authorityId:domain.authority_id,authorityEpoch:domain.authority_epoch};
          if(registration.writerProfile!=="broker_dsh_control_v1"||registration.storeId!==broker.realmId||dshAJson(baseline.authority)!==dshAJson(authority)||dshAJson(projectDshBrokerControlTarget(target,accepted.scope,authority,broker.realmId))!==dshAJson(request))aFail("DSH_A_CONTROL_RECEIPT_CONFLICT");
          const currentHead=get("SELECT operation_id FROM dsh_a_control_heads WHERE scope_id=? AND control_id=?",[domain.scope_id,target.controlId]);if(!output.current&&currentHead?.operation_id===broker.operationId)aFail("DSH_A_CONTROL_RECEIPT_REQUIRED");
          const receiptId="broker-control:"+brokerAdmissionDigest(broker),receipt={schemaVersion:1,scopeId:domain.scope_id,operationId:broker.operationId,ownerDomain:broker.domainId,receiptId,controlId:target.controlId,epoch:target.epoch,canonicalHash:target.canonicalHash,kind:"original_broker_control_receipt",brokerReceipt:broker,brokerCurrentAtObservation:output.current};
          const existing=get("SELECT * FROM dsh_a_control_domain_receipts WHERE scope_id=? AND operation_id=? AND owner_domain=?",[domain.scope_id,broker.operationId,broker.domainId]);
          if(existing){const old=authorityBody("dsh_a_control_domain_receipts",existing);if(dshAJson(old.brokerReceipt)!==dshAJson(broker))aFail("DSH_A_CONTROL_RECEIPT_CONFLICT");return {ok:true,receipt:old,replayed:true};}
          authorityWrite("dsh_a_control_domain_receipts",{scope_id:domain.scope_id,operation_id:broker.operationId,owner_domain:broker.domainId},{receipt_id:receiptId,receipt_hash:dshAHash(receipt)},receipt);
          const delivery=get("SELECT * FROM dsh_a_control_delivery_heads WHERE scope_id=? AND operation_id=? AND owner_domain=?",[domain.scope_id,broker.operationId,broker.domainId]);if(!delivery)aFail("DSH_A_DELIVERY_CONFLICT");const old=authorityBody("dsh_a_control_delivery_heads",delivery),next={...old,revision:aNumber(delivery.revision)+1,state:"receipt_observed"};
          authorityWrite("dsh_a_control_delivery_heads",{scope_id:domain.scope_id,operation_id:broker.operationId,owner_domain:broker.domainId},{revision:next.revision,fencing_token:delivery.fencing_token,delivery_state:"receipt_observed"},next,true);
          return {ok:true,receipt,replayed:false};
        });
      }finally{pending.delete(invocation);wake();}
    },
    async importControlReceipt(frame: object, context: unknown) {
      local();
      const invocation = {};
      pending.add(invocation);
      let view: KSwarmDshReplyView | undefined;
      try {
        body(
          frame,
          "control_receipt",
          context,
          (data) => {
            const opened = data as {
              request: DshARecord;
              reply: KSwarmDshReplyView;
            };
            dshAFields(opened.request, [
              "operationId",
              "ownerDomain",
              "receiptId",
            ]);
            view = opened.reply;
            return { ok: true };
          },
          "snapshot",
        );
        const raw = aApply(view!.waitKnown, undefined, []);
        retain(raw, aPromise(raw) ? "promise" : "unknown");
        assertStandardIpcPromise(raw, "DSH_A_OWNER_REPLY_UNCONFIRMED");
        await (raw as Promise<void>);
        return body(frame, "control_receipt", context, (data) => {
          requireProfile();
          const opened = data as {
              request: DshARecord;
              reply: KSwarmDshReplyView;
            },
            request = opened.request,
            reply = opened.reply;
          dshAFields(request, ["operationId", "ownerDomain", "receiptId"]);
          invokeSource(reply.assertKnown, undefined, [], true);
          if (
            (reply.operation !== "apply_dsh_control" &&
              reply.operation !== "read_dsh_domain") ||
            dshAJson(reply.scope) !== dshAJson(ownerBinding!.scope)
          )
            aFail("DSH_A_CONTROL_RECEIPT_REQUIRED");
          const domain = get(
            "SELECT scope_id FROM dsh_a_domains WHERE profile_id=? AND workspace_id=?",
            [ownerBinding!.scope.profileId, ownerBinding!.scope.workspaceId],
          );
          if (!domain) aFail("DSH_A_DOMAIN_REQUIRED");
          const targetRow = get(
            "SELECT * FROM dsh_a_control_targets WHERE scope_id=? AND operation_id=? AND owner_domain=?",
            [domain.scope_id, request.operationId, request.ownerDomain],
          );
          if (!targetRow) aFail("DSH_A_CONTROL_TARGET_REQUIRED");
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
          const input = captureIpcData(reply.input) as DshARecord,
            output = captureIpcData(reply.output) as DshARecord;
          const expectedInput =
            reply.operation === "apply_dsh_control"
              ? target.command
              : { scope: ownerBinding!.scope };
          if (
            input.budget !== null ||
            dshAJson(input.data) !== dshAJson(expectedInput) ||
            output.ok !== true
          )
            aFail("DSH_A_CONTROL_RECEIPT_REQUIRED");
          let control = output.control as DshARecord | undefined;
          if (reply.operation === "read_dsh_domain") {
            if (!aArray(output.controlHeads))
              aFail("DSH_A_CONTROL_RECEIPT_REQUIRED");
            const rows = output.controlHeads as DshARecord[];
            control = undefined;
            for (let i = 0; i < rows.length; i++)
              if (rows[i]!.id === target.controlId) {
                if (control) aFail("DSH_A_CONTROL_RECEIPT_CONFLICT");
                control = rows[i];
              }
          }
          if (!control) aFail("DSH_A_CONTROL_RECEIPT_REQUIRED");
          const command = target.command as DshARecord;
          const registered = get(
            "SELECT data_json FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",
            [domain.scope_id, request.ownerDomain],
          );
          if (!registered) aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
          const registration = captureIpcData(
            aJsonParse(registered.data_json as string),
          ) as DshARecord;
          const copy = captureIpcData(control) as DshARecord;
          delete copy.recordDigest;
          if (
            control.contract !== "dsh_owner_admission_v1" ||
            control.schemaVersion !== 1 ||
            control.id !== target.controlId ||
            control.writerStoreId !== registration.storeId ||
            control.recordDigest !== dshAHash(["dsh-record-v1", copy]) ||
            dshAJson(control.scope) !== dshAJson(ownerBinding!.scope) ||
            dshAJson(control.identity) !== dshAJson(command.identity) ||
            control.epoch !== command.epoch ||
            dshAJson(control.value) !== dshAJson(command.value) ||
            control.authorityRef !== command.authorityRef ||
            (command.type === "policy"
              ? control.axis !== command.axis
              : control.factKind !== command.factKind)
          )
            aFail("DSH_A_CONTROL_RECEIPT_CONFLICT");
          const receiptId = "dsh-owner-control:" + control.recordDigest;
          if (request.receiptId !== receiptId)
            aFail("DSH_A_CONTROL_RECEIPT_CONFLICT");
          const receipt = {
            schemaVersion: 1,
            scopeId: domain.scope_id,
            operationId: request.operationId,
            ownerDomain: request.ownerDomain,
            receiptId,
            controlId: target.controlId,
            epoch: target.epoch,
            canonicalHash: target.canonicalHash,
            kind: "original_b_control_receipt",
            ownerControl: control,
          };
          const existing = get(
            "SELECT data_json FROM dsh_a_control_domain_receipts WHERE scope_id=? AND operation_id=? AND owner_domain=?",
            [domain.scope_id, request.operationId, request.ownerDomain],
          );
          if (existing) {
            if (existing.data_json !== dshAJson(receipt))
              aFail("DSH_A_CONTROL_RECEIPT_CONFLICT");
            return { ok: true, receipt, replayed: true };
          }
          authorityWrite(
            "dsh_a_control_domain_receipts",
            {
              scope_id: domain.scope_id,
              operation_id: request.operationId,
              owner_domain: request.ownerDomain,
            },
            { receipt_id: receiptId, receipt_hash: dshAHash(receipt) },
            receipt,
          );
          const delivery = get(
            "SELECT * FROM dsh_a_control_delivery_heads WHERE scope_id=? AND operation_id=? AND owner_domain=?",
            [domain.scope_id, request.operationId, request.ownerDomain],
          );
          if (!delivery) aFail("DSH_A_DELIVERY_CONFLICT");
          const old = captureIpcData(
              aJsonParse(delivery.data_json as string),
            ) as DshARecord,
            next = {
              ...old,
              revision: aNumber(delivery.revision) + 1,
              state: "receipt_observed",
            };
          authorityWrite(
            "dsh_a_control_delivery_heads",
            {
              scope_id: domain.scope_id,
              operation_id: request.operationId,
              owner_domain: request.ownerDomain,
            },
            {
              revision: next.revision,
              fencing_token: delivery.fencing_token,
              delivery_state: "receipt_observed",
            },
            next,
            true,
          );
          return { ok: true, receipt };
        });
      } finally {
        pending.delete(invocation);
        wake();
      }
    },
    readOperation(frame: object, context: unknown) {
      return body(
        frame,
        "read_history",
        context,
        (data) => {
          requireProfile();
          dshAFields(data, ["schemaVersion", "query"]);
          if (data.schemaVersion !== 1) aFail("DSH_A_READ_INVALID");
          const query = data.query as DshARecord;
          dshAFields(
            query,
            query.kind === "command"
              ? ["kind", "commandId"]
              : query.kind === "control"
                ? ["kind", "operationId", "ownerDomain"]
                : ["kind", "bindingId"],
          );
          if (
            query.kind !== "command" &&
            query.kind !== "binding" &&
            query.kind !== "control"
          )
            aFail("DSH_A_READ_INVALID");
          const scope =
            ownerBinding?.scope ??
            (budgetBinding
              ? {
                  profileId: budgetBinding.binding.profileId,
                  workspaceId: budgetBinding.binding.workspaceId,
                }
              : undefined);
          if (!scope) aFail("DSH_A_SCOPE_REQUIRED");
          const domain = get(
            "SELECT scope_id FROM dsh_a_domains WHERE profile_id=? AND workspace_id=?",
            [scope.profileId, scope.workspaceId],
          );
          if (!domain) aFail("DSH_A_DOMAIN_REQUIRED");
          const decode = (table: string, row: DshARecord | undefined) => {
            if (!row) return null;
            return authorityBody(
              table as Parameters<typeof authorityBody>[0],
              row,
            );
          };
          if (query.kind === "control") {
            if (
              typeof query.operationId !== "string" ||
              typeof query.ownerDomain !== "string"
            )
              aFail("DSH_A_READ_INVALID");
            const args = [
              domain.scope_id,
              query.operationId,
              query.ownerDomain,
            ];
            return {
              ok: true,
              control: decode(
                "dsh_a_control_targets",
                get(
                  "SELECT * FROM dsh_a_control_targets WHERE scope_id=? AND operation_id=? AND owner_domain=?",
                  args,
                ),
              ),
              delivery: decode(
                "dsh_a_control_delivery_heads",
                get(
                  "SELECT * FROM dsh_a_control_delivery_heads WHERE scope_id=? AND operation_id=? AND owner_domain=?",
                  args,
                ),
              ),
              receipt: decode(
                "dsh_a_control_domain_receipts",
                get(
                  "SELECT * FROM dsh_a_control_domain_receipts WHERE scope_id=? AND operation_id=? AND owner_domain=?",
                  args,
                ),
              ),
            };
          }
          if (query.kind === "command") {
            if (typeof query.commandId !== "string")
              aFail("DSH_A_READ_INVALID");
            const row = get(
              "SELECT * FROM dsh_a_command_outbox WHERE scope_id=? AND command_id=?",
              [domain.scope_id, query.commandId],
            );
            const outbox = decode("dsh_a_command_outbox", row);
            if (row && outbox) {
              const command = outbox.command as DshARecord;
              if (
                !command ||
                command.commandId !== row.command_id ||
                outbox.scopeId !== row.scope_id ||
                command.operationKey !== row.operation_key ||
                command.semanticPayloadHash !== row.semantic_hash ||
                command.attemptPayloadHash !== row.attempt_hash ||
                command.bindingId !== row.binding_id ||
                command.inputId !== row.input_id ||
                outbox.targetDomain !== row.target_domain
              )
                aFail("DSH_A_GRAPH_CONFLICT");
            }
            return {
              ok: true,
              command: outbox,
              delivery: decode(
                "dsh_a_delivery_heads",
                get(
                  "SELECT * FROM dsh_a_delivery_heads WHERE scope_id=? AND command_id=?",
                  [domain.scope_id, query.commandId],
                ),
              ),
              receipt: decode(
                "dsh_a_owner_receipts",
                get(
                  "SELECT * FROM dsh_a_owner_receipts WHERE scope_id=? AND command_id=?",
                  [domain.scope_id, query.commandId],
                ),
              ),
            };
          }
          if (typeof query.bindingId !== "string") aFail("DSH_A_READ_INVALID");
          return {
            ok: true,
            binding: decode(
              "dsh_a_work_bindings",
              get(
                "SELECT * FROM dsh_a_work_bindings WHERE scope_id=? AND binding_id=?",
                [domain.scope_id, query.bindingId],
              ),
            ),
          };
        },
        "snapshot",
      );
    },
    async registerBrokerOwnerDomain(reply:object,context:unknown) {
      local();const invocation={};pending.add(invocation);
      try {
        dshAFields(context,["requestSource","bootstrapAuthority"]);if(context.requestSource!=="scheduler")aFail("DSH_A_OWNER_BINDING_REQUIRED");
        const view=invokeSource(readOriginalMainDshBrokerReply,undefined,[reply,context.bootstrapAuthority,owner,source]) as OriginalMainDshBrokerReply;
        const raw=aApply(view.waitKnown,undefined,[]);retain(raw,aPromise(raw)?"promise":"unknown");assertStandardIpcPromise(raw,"DSH_A_OWNER_REPLY_UNCONFIRMED");await raw;
        return body(reply,"register_broker_owner",context,data=>{
          requireProfile();const accepted=data as OriginalMainDshBrokerReply,output=captureIpcData(accepted.output) as DshARecord;
          dshAFields(output,["ok","domain","visibility","receipt","current"]);if(accepted.operation!=="baseline"&&accepted.operation!=="read"||output.ok!==true||output.current!==true)aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
          const baseline=readBrokerBaselineReceipt(output.receipt),domain=output.domain;dshAFields(domain,["schemaVersion","kind","ownerKind","domainId","storeId","scope","writerProfile","writerSchemaVersion"]);
          if(domain.schemaVersion!==1||domain.kind!=="broker_dsh"||domain.ownerKind!=="active_pointer"||domain.writerProfile!=="broker_dsh_control_v1"||domain.writerSchemaVersion!==9||domain.storeId!==baseline.realmId||domain.domainId!==baseline.domainId||dshAJson(domain.scope)!==dshAJson(accepted.scope)||dshAJson(domain.scope)!==dshAJson(baseline.scope)||(accepted.operation==="baseline"&&dshAJson(accepted.input)!==dshAJson(baseline.request)))aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
          const row=get("SELECT * FROM dsh_a_domains WHERE profile_id=? AND workspace_id=?",[accepted.scope.profileId,accepted.scope.workspaceId]);if(!row)aFail("DSH_A_DOMAIN_REQUIRED");
          const authority=baseline.authority as DshARecord;if(authority.authorityId!==row.authority_id||authority.authorityEpoch!==row.authority_epoch)aFail("DSH_A_OWNER_DOMAIN_CONFLICT");
          const registrationRef="dsh-a-broker-registration:"+dshAHash(["dsh-a-broker-registration-v1",row.scope_id,domain,baseline]);
          const registration={schemaVersion:1,scopeId:row.scope_id,domainId:domain.domainId,kind:"active_pointer",registrationRef,storeId:domain.storeId,storageScope:accepted.scope,writerProfile:domain.writerProfile,writerSchemaVersion:9,brokerBaseline:baseline};
          const peers=all("SELECT * FROM dsh_a_owner_domains WHERE scope_id=?",[row.scope_id]);for(let i=0;i<peers.length;i++){const peer=authorityBody("dsh_a_owner_domains",peers[i]!);if(peer.writerProfile==="broker_dsh_control_v1"&&peer.domainId!==domain.domainId)aFail("DSH_A_BROKER_REALM_CHANGED");}
          const old=get("SELECT * FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",[row.scope_id,domain.domainId]);
          if(accepted.operation==="read"){
            dshAFields(accepted.input,["schemaVersion","scope","authority","realmId","operationId"]);if(!old||accepted.input.realmId!==baseline.realmId||accepted.input.operationId!==baseline.operationId||dshAJson(accepted.input.authority)!==dshAJson(baseline.authority)||dshAJson(accepted.input.scope)!==dshAJson(baseline.scope))aFail("DSH_A_OWNER_DOMAIN_CONFLICT");
          }
          if(old){if(dshAJson(authorityBody("dsh_a_owner_domains",old))!==dshAJson(registration))aFail("DSH_A_OWNER_DOMAIN_CONFLICT");return {ok:true,registration,replayed:true};}
          authorityWrite("dsh_a_owner_domains",{scope_id:row.scope_id,owner_domain:domain.domainId},{owner_kind:"active_pointer",registration_ref:registrationRef},registration);
          const controls=all("SELECT data_json FROM dsh_a_control_heads WHERE scope_id=?",[row.scope_id]);for(let i=0;i<controls.length;i++)controlTargets(row.scope_id,captureIpcData(aJsonParse(controls[i]!.data_json as string)) as DshARecord);
          return {ok:true,registration,replayed:false};
        });
      }finally{pending.delete(invocation);wake();}
    },
    async registerOwnerDomain(reply: object, context: unknown) {
      local();
      if (!ownerBinding) aFail("DSH_A_OWNER_BINDING_REQUIRED");
      const invocation = {};
      pending.add(invocation);
      try {
        const view = invokeSource(readOriginalKSwarmDshReply, undefined, [
          ownerBinding.service,
          ownerBinding.admission,
          reply,
        ]) as KSwarmDshReplyView;
        const raw = aApply(view.waitKnown, undefined, []);
        retain(raw, aPromise(raw) ? "promise" : "unknown");
        assertStandardIpcPromise(raw, "DSH_A_OWNER_REPLY_UNCONFIRMED");
        await (raw as Promise<void>);
        invokeSource(view.assertKnown, undefined, [], true);
        return body(reply, "register_owner", context, (value) => {
          requireProfile();
          const accepted = value as KSwarmDshReplyView;
          if (
            accepted.operation !== "read_dsh_domain" ||
            dshAJson(accepted.scope) !== dshAJson(ownerBinding.scope)
          )
            aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
          const input = captureIpcData(accepted.input) as DshARecord,
            output = captureIpcData(accepted.output) as DshARecord;
          dshAFields(input, ["data", "budget"]);
          dshAFields(input.data, ["scope"]);
          if (
            input.budget !== null ||
            dshAJson(input.data.scope) !== dshAJson(ownerBinding.scope) ||
            output.ok !== true
          )
            aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
          const domain = output.domain as DshARecord;
          dshAFields(domain, [
            "schemaVersion",
            "kind",
            "ownerKind",
            "domainId",
            "storeId",
            "scope",
            "writerProfile",
            "writerSchemaVersion",
            "nativeRevision",
          ]);
          if (
            domain.schemaVersion !== 1 ||
            domain.kind !== "kswarm_dsh" ||
            domain.ownerKind !== "kswarm_dsh" ||
            domain.writerProfile !== "dsh_admission_owner_writer_v1" ||
            domain.writerSchemaVersion !== 8 ||
            typeof domain.domainId !== "string" ||
            !domain.domainId ||
            typeof domain.storeId !== "string" ||
            !domain.storeId ||
            !aInteger(domain.nativeRevision) ||
            aNumber(domain.nativeRevision) < 0 ||
            dshAJson(domain.scope) !== dshAJson(ownerBinding.scope)
          )
            aFail("DSH_A_OWNER_DOMAIN_REQUIRED");
          const row = get(
            "SELECT * FROM dsh_a_domains WHERE profile_id=? AND workspace_id=?",
            [ownerBinding.scope.profileId, ownerBinding.scope.workspaceId],
          );
          if (!row) aFail("DSH_A_DOMAIN_REQUIRED");
          const registrationRef =
            "dsh-a-owner-registration:" +
            dshAHash([
              "dsh-a-owner-registration-v1",
              row.scope_id,
              domain.domainId,
              domain.storeId,
              domain.writerProfile,
              domain.writerSchemaVersion,
            ]);
          const registration = {
            schemaVersion: 1,
            scopeId: row.scope_id,
            domainId: domain.domainId,
            kind: "work",
            registrationRef,
            storeId: domain.storeId,
            storageScope: ownerBinding.scope,
            writerProfile: domain.writerProfile,
            writerSchemaVersion: 8,
          };
          const old = get(
            "SELECT data_json FROM dsh_a_owner_domains WHERE scope_id=? AND owner_domain=?",
            [row.scope_id, domain.domainId],
          );
          if (old) {
            if (old.data_json !== dshAJson(registration))
              aFail("DSH_A_OWNER_DOMAIN_CONFLICT");
            return { ok: true, registration, replayed: true };
          }
          authorityWrite(
            "dsh_a_owner_domains",
            { scope_id: row.scope_id, owner_domain: domain.domainId },
            { owner_kind: "work", registration_ref: registrationRef },
            registration,
          );
          const controls = all(
            "SELECT data_json FROM dsh_a_control_heads WHERE scope_id=?",
            [row.scope_id],
          );
          for (let i = 0; i < controls.length; i++)
            controlTargets(
              row.scope_id,
              captureIpcData(
                aJsonParse(controls[i]!.data_json as string),
              ) as DshARecord,
            );
          return { ok: true, registration };
        });
      } finally {
        pending.delete(invocation);
        wake();
      }
    },
  };
}
