/**
 * Default NDA Harness preset. Main stays on the Implement combo.
 *
 * Production L1 stays disabled after Phase 0B FAIL. Direct-task planning can
 * describe the experimental L1 path, but resolved production policy remains L2.
 */
export const name = 'nda-harness-preset'
export const inject = []
export const PRESET_ID = 'nda-harness'
export const MAIN_COMBO = 'Implement'

export function planDirectTask(input = {}) {
  const simple = input.clear_goal === true
    && input.locally_verifiable === true
    && Array.isArray(input.risk_flags)
    && input.risk_flags.length === 0
    && input.proposed_level === 'L1'
  // Fixture helper: tests may request the intended L1 direct path without
  // enabling production. The returned productionL1 flag stays false.
  if (input.experimental_l1 === true && input.guard === true && simple) {
    return {
      level: 'L1',
      reasons: ['experimental_fixture'],
      decisionCalls: 0,
      spawnCalls: 0,
      githubCalls: 0,
      delegate: false,
      productionL1: false,
      mainCombo: MAIN_COMBO,
    }
  }
  return {
    level: 'L2',
    reasons: ['l1_disabled', 'full_sdd'],
    decisionCalls: 0,
    spawnCalls: 1,
    githubCalls: input.workflow_mode === 'strict' ? 1 : 0,
    delegate: true,
    productionL1: false,
    mainCombo: MAIN_COMBO,
  }
}

export function apply(ctx) {
  // Preset nda-harness is registered once by the Cordis agent-preset row.
  // This helper keeps Main on Implement and production L1 disabled.
  void ctx
}
