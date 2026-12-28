import { parseMandateProjection } from '../../../src/runtime/admission/parse.js';
import { readOriginalGithubSourceScanForAdmission } from '../dsh-github-source-scan.js';
import { parseGithubSourceScan } from '../../../src/runtime/multi-agent/dsh-github-source-storage.js';
import {
  readOriginalMainDshBootstrapAuthority, readOriginalMainDshClock,
} from '../main-dsh-bootstrap-authority.js';
import {
  dshAJson, dshAHash, dshAFields, dshAInputKey, type DshARecord,
} from '../../../src/runtime/multi-agent/dsh-admission-data.js';
import { aNumber, aApply, aFreeze, aPush, aWG, aFreezeData, aFail } from './intrinsics.js';
import type { AdmissionServices } from './services.js';
import type {
  DshAutoAdmissionWindowView, DshDraftAdmissionRequestView, DshAdmissionPlan,
  FrozenAutoAdmissionWindow,
} from './contracts.js';

type Dependencies = Pick<
  AdmissionServices,
  | 'owner' | 'source' | 'pending' | 'admissionProposals' | 'draftProposals'
  | 'currentRevision' | 'wake' | 'pureLocal' | 'invokeSource' | 'get' | 'all'
  | 'requireProfile' | 'authorityBody' | 'currentAdmissionBaseline' | 'body'
>;

export function createPlanViews({
  owner, source, pending, admissionProposals, draftProposals, currentRevision, wake, pureLocal,
  invokeSource, get, all, requireProfile, authorityBody, currentAdmissionBaseline, body,
}: Dependencies) {
  return {
    readAdmissionPlans(
      realm: unknown,
      token: object,
    ): readonly DshAdmissionPlan[] {
      if (realm !== source) aFail("DSH_A_ORIGINAL_SOURCE_REQUIRED");
      const root = {};
      pending.add(root);
      try {
        const observed = invokeSource(
          readOriginalGithubSourceScanForAdmission,
          undefined,
          [token, realm, owner, source],
        ) as ReturnType<typeof readOriginalGithubSourceScanForAdmission>;
        const scan = parseGithubSourceScan(observed.data),
          authority = observed.authority;
        if (
          !authority ||
          authority.kind !== "source_binding" ||
          authority.sourceBindingId !== scan.bindingId
        )
          aFail("DSH_A_SOURCE_SCAN_SCOPE");
        const scope = {
          profileId: authority.profileId,
          workspaceId: authority.workspaceId,
        };
        let nativeLocal: (() => void) | undefined;
        const read = () =>
          body(
            scope,
            "read_domain",
            { requestSource: "scheduler", bootstrapAuthority: realm },
            () => {
              requireProfile();
              const native = invokeSource(
                readOriginalMainDshBootstrapAuthority,
                undefined,
                [realm, owner, source],
              ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
              nativeLocal = native.assertLocal;
              invokeSource(observed.assertCurrent, undefined, [], true);
              const floor = get(
                  "SELECT store_id FROM dsh_a_profile WHERE singleton=1",
                )!,
                scopeId = dshAHash(["dsh-a-domain-v1", floor.store_id, scope]);
              const mandates = all(
                "SELECT m.* FROM dsh_a_mandates m JOIN dsh_a_mandate_heads h ON h.scope_id=m.scope_id AND h.mandate_id=m.mandate_id AND h.mandate_revision=m.mandate_revision WHERE m.scope_id=? ORDER BY m.mandate_id",
                [scopeId],
              );
              const result: DshARecord[] = [];
              for (let i = 0; i < scan.candidates.length; i++) {
                const envelope = scan.candidates[i]!.envelope as DshARecord;
                if (envelope.kind !== "created" && envelope.kind !== "edited")
                  continue;
                const inputId = "dsh-input:" + dshAInputKey(envelope),
                  input = get(
                    "SELECT input_id FROM dsh_a_inbox WHERE input_id=?",
                    [inputId],
                  );
                if (!input) continue;
                let duplicate = false;
                for (let j = 0; j < result.length; j++)
                  if (result[j]!.inputId === inputId) duplicate = true;
                if (duplicate) continue;
                const proofVersion = aNumber(envelope.provenanceVersion),
                  proof = get(
                    "SELECT proof_hash FROM dsh_a_input_proofs WHERE input_id=? AND proof_version=?",
                    [inputId, proofVersion],
                  );
                for (let j = 0; j < mandates.length; j++) {
                  const projection = parseMandateProjection(
                      authorityBody("dsh_a_mandates", mandates[j]!).projection,
                    ),
                    document = projection.document;
                  if (document.sourceBindingId !== scan.bindingId) continue;
                  const selection = get(
                    "SELECT * FROM dsh_a_selection_heads WHERE scope_id=? AND input_id=? AND mandate_id=?",
                    [scopeId, inputId, document.mandateId],
                  );
                  const selected = selection ? aNumber(selection.revision) : 0;
                  if (selected !== 0 && selected !== 1 && selected !== 2)
                    aFail("DSH_A_SELECTION_CONFLICT");
                  const work = get(
                    "SELECT * FROM dsh_a_work_bindings WHERE scope_id=? AND stable_thread_key=? AND generation=1",
                    [scopeId, dshAHash(envelope.thread)],
                  );
                  const attempts = all(
                    "SELECT * FROM dsh_a_assessment_attempts WHERE scope_id=? AND input_id=? AND mandate_id=? ORDER BY assessment_version DESC",
                    [scopeId, inputId, document.mandateId],
                  );
                  let attemptRow: DshARecord | undefined;
                  for (let k = 0; k < attempts.length; k++)
                    if (attempts[k]!.mandate_revision === document.revision) {
                      attemptRow = attempts[k];
                      break;
                    }
                  const outbox = get(
                    "SELECT command_id FROM dsh_a_command_outbox WHERE scope_id=? AND input_id=? ORDER BY rowid DESC LIMIT 1",
                    [scopeId, inputId],
                  );
                  let candidateId: string | null = null,
                    attemptId: string | null = null,
                    requestedVersion: 1 | 2 = selected === 0 ? 1 : 2,
                    disposition: DshAdmissionPlan["disposition"] = "assess";
                  if (attemptRow) {
                    const attempt = authorityBody(
                      "dsh_a_assessment_attempts",
                      attemptRow,
                    );
                    attemptId = attempt.attemptId as string;
                    requestedVersion = attemptRow.assessment_version as 1 | 2;
                    const candidates = all(
                      "SELECT * FROM dsh_a_assessment_candidates WHERE scope_id=? AND attempt_id=? ORDER BY candidate_id",
                      [scopeId, attemptId],
                    );
                    const final = get(
                      "SELECT candidate_id FROM dsh_a_assessments WHERE scope_id=? AND attempt_id=?",
                      [scopeId, attemptId],
                    );
                    if (final) candidateId = final.candidate_id as string;
                    else if (candidates.length === 1)
                      candidateId = authorityBody(
                        "dsh_a_assessment_candidates",
                        candidates[0]!,
                      ).candidateId as string;
                    disposition = candidateId
                      ? "evaluate"
                      : candidates.length > 1
                        ? "review"
                        : "assess";
                    const decided = get(
                      "SELECT decision_id FROM dsh_a_decisions WHERE scope_id=? AND input_id=? AND mandate_id=? AND mandate_revision=? AND assessment_version=? LIMIT 1",
                      [
                        scopeId,
                        inputId,
                        document.mandateId,
                        document.revision,
                        requestedVersion,
                      ],
                    );
                    if (decided && !outbox) disposition = "review";
                  }
                  if (outbox) disposition = "reconcile";
                  if (
                    !proof ||
                    document.status !== "active" ||
                    (selected === 2 && !attemptRow)
                  )
                    disposition = "review";
                  aPush(result, {
                    bindingId: scan.bindingId,
                    inputId,
                    proofVersion,
                    mandateId: document.mandateId,
                    requestedVersion,
                    expectedSelectionRevision: selected,
                    expectedBindingRevision: work ? aNumber(work.revision) : 0,
                    attemptId,
                    candidateId,
                    disposition,
                  });
                }
              }
              return result;
            },
            "snapshot",
          ) as unknown as Omit<
            DshAdmissionPlan,
            "assertCurrent" | "assertLocal"
          >[];
        const values = aFreezeData(read()),
          revision = currentRevision();
        const assertLocal = () => {
          pureLocal();
          nativeLocal?.();
          observed.assertCurrent();
          if (currentRevision() !== revision)
            aFail("DSH_A_ADMISSION_PLAN_STALE");
        };
        const assertCurrent = () => {
          assertLocal();
          if (dshAJson(read()) !== dshAJson(values))
            aFail("DSH_A_ADMISSION_PLAN_STALE");
          assertLocal();
        };
        const result: DshAdmissionPlan[] = [];
        for (let i = 0; i < values.length; i++)
          aPush(result, aFreeze({ ...values[i]!, assertCurrent, assertLocal }));
        return aFreeze(result);
      } finally {
        pending.delete(root);
        wake();
      }
    },
    readDraftAdmissionRequest(
      realm: unknown,
      proposal: object,
    ): DshDraftAdmissionRequestView {
      const row = (aApply(aWG, admissionProposals, [proposal]) ??
        aApply(aWG, draftProposals, [proposal])) as
        | { realm: unknown; view: DshDraftAdmissionRequestView }
        | undefined;
      if (!row || row.realm !== realm)
        aFail("DSH_A_ORIGINAL_ADMISSION_PROPOSAL_REQUIRED");
      row.view.assertCurrent();
      row.view.assertLocal();
      return row.view;
    },
    readWindowBaseline(
      realm: unknown,
      sourceBindingId: string,
      mandateId: string,
    ) {
      let native:
        | ReturnType<typeof readOriginalMainDshBootstrapAuthority>
        | undefined;
      const read = () =>
        body(
          { sourceBindingId, mandateId },
          "read_window",
          { requestSource: "scheduler", bootstrapAuthority: realm },
          () => {
            requireProfile();
            native = invokeSource(
              readOriginalMainDshBootstrapAuthority,
              undefined,
              [realm, owner, source],
            ) as ReturnType<typeof readOriginalMainDshBootstrapAuthority>;
            const baseline = currentAdmissionBaseline(
              sourceBindingId,
              mandateId,
            );
            return { expectedPrefixModeHash: baseline.prefixModeHash };
          },
          "snapshot",
        ) as { expectedPrefixModeHash: string };
      const value = read(),
        revision = currentRevision();
      const assertLocal = () => {
        pureLocal();
        native!.assertLocal();
        if (currentRevision() !== revision)
          aFail("DSH_A_WINDOW_GUARD_CHANGED");
      };
      const assertCurrent = () => {
        assertLocal();
        if (read().expectedPrefixModeHash !== value.expectedPrefixModeHash)
          aFail("DSH_A_WINDOW_GUARD_CHANGED");
        assertLocal();
      };
      return aFreeze({ ...value, assertCurrent, assertLocal });
    },
    readAutoAdmissionWindow(
      realm: unknown,
      sourceBindingId: string,
      mandateId: string,
    ): DshAutoAdmissionWindowView | null {
      const exists = body(
        { sourceBindingId, mandateId },
        "read_window",
        { requestSource: "scheduler", bootstrapAuthority: realm },
        () => {
          requireProfile();
          return Boolean(
            get(
              "SELECT window_id FROM dsh_a_windows WHERE source_binding_id=? AND json_extract(data_json,'$.mandateId')=? LIMIT 1",
              [sourceBindingId, mandateId],
            ),
          );
        },
        "snapshot",
      );
      if (!exists) return null;
      let clock: ReturnType<typeof readOriginalMainDshClock> | undefined;
      const read = () =>
        body(
          { sourceBindingId, mandateId },
          "read_window",
          { requestSource: "scheduler", bootstrapAuthority: realm },
          () => {
            requireProfile();
            const basis = currentAdmissionBaseline(sourceBindingId, mandateId);
            const row = get(
              "SELECT * FROM dsh_a_windows WHERE scope_id=? AND source_binding_id=? AND prefix_mode_hash=?",
              [basis.domainRow.scope_id, sourceBindingId, basis.prefixModeHash],
            );
            if (!row) aFail("DSH_A_WINDOW_UNCONFIRMED");
            const stored = authorityBody("dsh_a_windows", row),
              window = stored.window as unknown as FrozenAutoAdmissionWindow;
            dshAFields(window, [
              "windowId",
              "sourceBindingId",
              "prefixModeGuardsHash",
              "admissionGrantHash",
              "effectiveAt",
              "baselineCheckpointRef",
              "providerTimeBasisProofRef",
              "freshnessPolicyVersion",
            ]);
            if (
              stored.qualification !== "operational-v1" ||
              stored.profile !== "freshness_operational_v1" ||
              stored.isolationMs !== 300000 ||
              stored.sourceBindingId !== sourceBindingId ||
              stored.mandateId !== mandateId ||
              stored.mandateRevision !== basis.mandate.revision ||
              stored.configurationRevision !==
                basis.configurationRow.revision ||
              window.windowId !== row.window_id ||
              window.prefixModeGuardsHash !== basis.prefixModeHash ||
              window.sourceBindingId !== sourceBindingId
            )
              aFail("DSH_A_WINDOW_REBASELINE_REQUIRED");
            clock = invokeSource(readOriginalMainDshClock, undefined, [
              realm,
              owner,
              source,
            ]) as ReturnType<typeof readOriginalMainDshClock>;
            if (
              clock.projection.state !== "verified" ||
              clock.projection.domainId !== stored.clockDomain ||
              clock.projection.qualificationEpoch !== stored.clockEpoch ||
              clock.projection.nowMs < aNumber(stored.maxObservedAt)
            )
              aFail("DSH_A_WINDOW_TIME_UNCONFIRMED");
            invokeSource(clock.assertLocal, undefined, [], true);
            return {
              window,
              observationsEndAt: stored.observationsEndAt,
              qualification: "operational-v1",
              profile: "freshness_operational_v1",
              isolationMs: 300000,
            };
          },
          "snapshot",
        ) as Omit<DshAutoAdmissionWindowView, "assertCurrent" | "assertLocal">;
      const snapshot = aFreezeData(read()),
        version = currentRevision();
      const assertLocal = () => {
        pureLocal();
        if (currentRevision() !== version)
          aFail("DSH_A_WINDOW_GUARD_CHANGED");
        clock!.assertLocal();
      };
      const assertCurrent = () => {
        assertLocal();
        if (dshAJson(read()) !== dshAJson(snapshot))
          aFail("DSH_A_WINDOW_GUARD_CHANGED");
        assertLocal();
      };
      return aFreeze({ ...snapshot, assertCurrent, assertLocal });
    },
  };
}
