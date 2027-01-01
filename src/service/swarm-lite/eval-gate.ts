/**
 * Independent Go/No-Go Gate Evaluator implementing v1.4 §8.4 (restored v1.1 strict gates).
 */

export interface ArmMetrics {
  totalRuns: number;
  passedRuns: number;
  reworkRounds: number;
  totalBilledUsd: number;
  prefixCacheHitRate: number;
  medianWallclockMs: number;
}

export interface EvalGateInput {
  control: ArmMetrics;
  treatment: ArmMetrics;
  scFalseNegatives: number;
  indFalsePositives: number;
  fiPassedCount: number;
  fiTotalCount: number;
}

export interface GateCheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

export interface EvalGateVerdict {
  decision: 'GO' | 'NO_GO';
  checks: GateCheckResult[];
}

export function evaluateSwarmPilotGates(input: EvalGateInput): EvalGateVerdict {
  const checks: GateCheckResult[] = [];

  const controlRate = input.control.totalRuns > 0 ? input.control.passedRuns / input.control.totalRuns : 0;
  const treatmentRate = input.treatment.totalRuns > 0 ? input.treatment.passedRuns / input.treatment.totalRuns : 0;

  // Gate 1: SC one-shot delivery pass rate (strict v1.1/v1.4)
  // Treatment >= 85% AND >= Control + 20pp; if Control >= 80%, Treatment MUST be >= 95%
  const gate1Pass =
    controlRate >= 0.8
      ? treatmentRate >= 0.95
      : treatmentRate >= 0.85 && treatmentRate - controlRate >= 0.2 - 1e-9;
  checks.push({
    name: 'gate1_sc_pass_rate',
    passed: gate1Pass,
    detail: `control=${(controlRate * 100).toFixed(1)}% treatment=${(treatmentRate * 100).toFixed(1)}%`,
  });

  // Gate 2: Rework rounds reduced by >= 50%
  const reworkReduction =
    input.control.reworkRounds > 0
      ? (input.control.reworkRounds - input.treatment.reworkRounds) / input.control.reworkRounds
      : input.treatment.reworkRounds === 0
        ? 1
        : 0;
  checks.push({
    name: 'gate2_rework_reduction',
    passed: reworkReduction >= 0.5 - 1e-9,
    detail: `control=${input.control.reworkRounds} treatment=${input.treatment.reworkRounds} reduction=${(reworkReduction * 100).toFixed(1)}%`,
  });

  // Gate 3: Cost per successful delivery <= 1.15x Control AND Prefix Cache hit rate >= Control AND routing errors = 0
  const controlCostPerSuccess =
    input.control.passedRuns > 0 ? input.control.totalBilledUsd / input.control.passedRuns : Number.POSITIVE_INFINITY;
  const treatmentCostPerSuccess =
    input.treatment.passedRuns > 0 ? input.treatment.totalBilledUsd / input.treatment.passedRuns : Number.POSITIVE_INFINITY;
  const costRatio =
    Number.isFinite(controlCostPerSuccess) && controlCostPerSuccess > 0
      ? treatmentCostPerSuccess / controlCostPerSuccess
      : Number.POSITIVE_INFINITY;
  const gate3Pass =
    costRatio <= 1.15 + 1e-9 &&
    input.treatment.prefixCacheHitRate >= input.control.prefixCacheHitRate - 1e-9 &&
    input.scFalseNegatives === 0 &&
    input.indFalsePositives === 0;
  checks.push({
    name: 'gate3_cost_cache_routing',
    passed: gate3Pass,
    detail: `costRatio=${costRatio.toFixed(3)} cache=${input.treatment.prefixCacheHitRate.toFixed(3)}/${input.control.prefixCacheHitRate.toFixed(3)} fn=${input.scFalseNegatives} fp=${input.indFalsePositives}`,
  });

  // Gate 4: End-to-end wall-clock Treatment <= Control
  checks.push({
    name: 'gate4_wallclock',
    passed: input.treatment.medianWallclockMs <= input.control.medianWallclockMs,
    detail: `control=${input.control.medianWallclockMs}ms treatment=${input.treatment.medianWallclockMs}ms`,
  });

  // Gate 5: FI 100% pass
  checks.push({
    name: 'gate5_fault_injection',
    passed: input.fiTotalCount > 0 && input.fiPassedCount === input.fiTotalCount,
    detail: `passed=${input.fiPassedCount}/${input.fiTotalCount}`,
  });

  return {
    decision: checks.every((c) => c.passed) ? 'GO' : 'NO_GO',
    checks,
  };
}
