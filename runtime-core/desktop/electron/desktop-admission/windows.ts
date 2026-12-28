import { hashA2Data } from '../../../src/runtime/admission/hash.js';
import { instantMs } from '../../../src/runtime/admission/parse.js';
import { readOriginalGithubProviderDateFact } from '../dsh-github-source-session.js';
import { readOriginalDshAdmissionReferences, readOriginalMainDshClock } from '../main-dsh-bootstrap-authority.js';
import {
  dshAJson, dshAHash, dshAFields, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aApply, aInteger, ADate, aIso, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';
import type { FrozenAutoAdmissionWindow } from './contracts.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'writeOperation' | 'extendGuard' | 'pureLocal'
  | 'invokeSource' | 'get' | 'all' | 'requireProfile' | 'sourceCheckpoint'
  | 'authorityWrite' | 'authorityBody' | 'currentAdmissionBaseline' | 'body'
>;

export function createWindowActions({
  owner, source, writeOperation, extendGuard, pureLocal, invokeSource, get, all,
  requireProfile, sourceCheckpoint, authorityWrite, authorityBody, currentAdmissionBaseline,
  body,
}: Dependencies) {
  return {
    establishWindow(frame: object, context: unknown) {
      return body(frame, "admission_window", context, (data) => {
        requireProfile();
        dshAFields(data, [
          "schemaVersion",
          "sourceBindingId",
          "mandateId",
          "expectedPrefixModeHash",
        ]);
        if (
          data.schemaVersion !== 1 ||
          typeof data.sourceBindingId !== "string" ||
          typeof data.mandateId !== "string" ||
          typeof data.expectedPrefixModeHash !== "string"
        )
          aFail("DSH_A_WINDOW_INVALID");
        const basis = currentAdmissionBaseline(
          data.sourceBindingId,
          data.mandateId,
        );
        if (data.expectedPrefixModeHash !== basis.prefixModeHash)
          aFail("DSH_A_WINDOW_GUARD_CHANGED");
        for (let i = 0; i < basis.modes.length; i++)
          if ((basis.modes[i]!.value as DshARecord).mode !== "auto_draft")
            aFail("DSH_A_WINDOW_AUTO_REQUIRED");
        const refs = invokeSource(
          readOriginalDshAdmissionReferences,
          undefined,
          [source, frame, "admission_window"],
        ) as { providerDateFact?: object };
        if (!refs.providerDateFact) aFail("DSH_A_WINDOW_TIME_UNCONFIRMED");
        const fact = invokeSource(
          readOriginalGithubProviderDateFact,
          undefined,
          [refs.providerDateFact, source, owner, source],
        ) as ReturnType<typeof readOriginalGithubProviderDateFact>;
        if (
          fact.sourceBindingId !== data.sourceBindingId ||
          fact.configurationRevision !== basis.configurationRow.revision ||
          fact.credentialEpoch !==
            (
              (basis.configuration.binding as DshARecord)
                .authScope as DshARecord
            ).credentialEpoch ||
          fact.providerAccountId !==
            (
              (basis.configuration.binding as DshARecord)
                .authScope as DshARecord
            ).providerAccountId ||
          dshAJson(fact.repository) !== dshAJson(basis.configuration.repository)
        )
          aFail("DSH_A_WINDOW_TIME_SCOPE");
        const clock = invokeSource(readOriginalMainDshClock, undefined, [
          source,
          owner,
          source,
        ]) as ReturnType<typeof readOriginalMainDshClock>;
        if (clock.projection.state !== "verified")
          aFail("DSH_A_WINDOW_TIME_UNCONFIRMED");
        extendGuard(() => {
          invokeSource(fact.assertLocal, undefined, [], true);
          invokeSource(clock.assertLocal, undefined, [], true);
          pureLocal();
        });
        const checkpointRow = get(
          "SELECT * FROM dsh_a_source_content_checkpoints WHERE binding_id=?",
          [data.sourceBindingId],
        );
        if (!checkpointRow) aFail("DSH_A_WINDOW_BASELINE_REQUIRED");
        const checkpoint = sourceCheckpoint(checkpointRow) as DshARecord;
        const previousWindows = all(
          "SELECT * FROM dsh_a_windows WHERE scope_id=?",
          [basis.domainRow.scope_id],
        );
        for (let i = 0; i < previousWindows.length; i++) {
          const previous = authorityBody("dsh_a_windows", previousWindows[i]!);
          if (
            typeof previous.maxObservedAt !== "number" ||
            !aInteger(previous.maxObservedAt) ||
            clock.projection.nowMs < previous.maxObservedAt
          )
            aFail("DSH_A_CLOCK_ROLLBACK");
        }
        const old = get(
          "SELECT * FROM dsh_a_windows WHERE scope_id=? AND source_binding_id=? AND prefix_mode_hash=?",
          [
            basis.domainRow.scope_id,
            data.sourceBindingId,
            basis.prefixModeHash,
          ],
        );
        if (old) {
          const accepted = authorityBody("dsh_a_windows", old);
          if (
            accepted.clockDomain !== clock.projection.domainId ||
            accepted.clockEpoch !== clock.projection.qualificationEpoch ||
            accepted.configurationRevision !==
              basis.configurationRow.revision ||
            accepted.mandateId !== data.mandateId ||
            accepted.mandateRevision !== basis.mandate.revision
          )
            aFail("DSH_A_WINDOW_REBASELINE_REQUIRED");
          return { ok: true, window: accepted.window, replayed: true };
        }
        const effectiveMs = instantMs(fact.exclusiveSecondUpperBound) + 300000;
        const observationsEndAt = basis.mandate.validUntil;
        if (
          !aInteger(effectiveMs) ||
          effectiveMs >= instantMs(observationsEndAt) ||
          effectiveMs < clock.projection.nowMs
        )
          aFail("DSH_A_WINDOW_TIME_UNCONFIRMED");
        const admissionGrantHash = hashA2Data([
          "dsh-a-operational-window-grant-v1",
          basis.mandate,
          basis.heads,
          checkpoint.scanId,
          clock.projection.domainId,
          clock.projection.qualificationEpoch,
        ]);
        const window: FrozenAutoAdmissionWindow = {
          windowId:
            "dsh-window:" +
            dshAHash([
              "dsh-a-operational-window-v1",
              basis.domainRow.scope_id,
              data.sourceBindingId,
              basis.prefixModeHash,
              admissionGrantHash,
            ]),
          sourceBindingId: data.sourceBindingId,
          prefixModeGuardsHash: basis.prefixModeHash,
          admissionGrantHash,
          effectiveAt: aApply(aIso, new ADate(effectiveMs), []) as string,
          baselineCheckpointRef: checkpoint.scanId as string,
          providerTimeBasisProofRef: fact.factRef,
          freshnessPolicyVersion: 1,
        };
        const value = {
          schemaVersion: 1,
          scopeId: basis.domainRow.scope_id,
          sourceBindingId: data.sourceBindingId,
          mandateId: data.mandateId,
          mandateRevision: basis.mandate.revision,
          configurationRevision: basis.configurationRow.revision,
          window,
          observationsEndAt,
          qualification: "operational-v1",
          profile: "freshness_operational_v1",
          isolationMs: 300000,
          clockDomain: clock.projection.domainId,
          clockEpoch: clock.projection.qualificationEpoch,
          maxObservedAt: clock.projection.nowMs,
          providerDate: {
            factRef: fact.factRef,
            attemptId: fact.attemptId,
            rawBodyHash: fact.rawBodyHash,
            rawDate: fact.rawDate,
            secondLowerBound: fact.secondLowerBound,
            exclusiveSecondUpperBound: fact.exclusiveSecondUpperBound,
            clockRelation: "unconfirmed",
          },
          baselineCheckpointRevision: checkpoint.revision,
        };
        invokeSource(clock.assertCurrent, undefined, [], true);
        authorityWrite(
          "dsh_a_windows",
          {
            scope_id: basis.domainRow.scope_id,
            source_binding_id: data.sourceBindingId,
            prefix_mode_hash: basis.prefixModeHash,
          },
          { window_id: window.windowId },
          value,
        );
        // This is the original domain's metadata activation after all actual
        // owner fences. It grants neither a model attempt nor an N reservation.
        if (basis.domain.state !== "active") {
          const revision = aNumber(basis.domain.revision) + 1,
            next = { ...basis.domain, revision, state: "active" };
          const previous = writeOperation.kind;
          writeOperation.kind = "authority";
          try {
            authorityWrite(
              "dsh_a_domains",
              { scope_id: basis.domainRow.scope_id },
              {
                profile_id: basis.domainRow.profile_id,
                workspace_id: basis.domainRow.workspace_id,
                principal_id: basis.domainRow.principal_id,
                budget_owner_id: basis.domainRow.budget_owner_id,
                budget_account_id: basis.domainRow.budget_account_id,
                budget_unit_profile: basis.domainRow.budget_unit_profile,
                authority_id: basis.domainRow.authority_id,
                authority_epoch: basis.domainRow.authority_epoch,
                revision,
                state: "active",
              },
              next,
              true,
            );
          } finally {
            writeOperation.kind = previous;
          }
        }
        return { ok: true, window, replayed: false };
      });
    },
  };
}
