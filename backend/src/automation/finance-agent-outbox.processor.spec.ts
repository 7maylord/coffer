import { describe, expect, it } from 'vitest';
import {
  financeAgentDecides,
  financeAgentPolicyState,
  isSeededProcurementAgent,
} from './finance-agent-outbox.processor.js';

describe('Finance Agent policy outcomes', () => {
  it.each([
    ['ALLOW', 'POLICY_ALLOWED'],
    ['REQUIRES_APPROVAL', 'POLICY_APPROVAL_REQUIRED'],
    ['DENY', 'POLICY_DENIED'],
  ] as const)('maps %s without widening authority', (outcome, state) => {
    expect(financeAgentPolicyState(outcome)).toBe(state);
  });
});

describe('Finance Agent procurement selection', () => {
  it('accepts only the exact seeded service and vendor registration', () => {
    expect(
      isSeededProcurementAgent({
        allowedActions: ['purchase:document-classification'],
        vendorAllowlist: ['mock-document-classifier'],
      }),
    ).toBe(true);
    expect(
      isSeededProcurementAgent({
        allowedActions: [
          'purchase:document-classification',
          'purchase:anything',
        ],
        vendorAllowlist: ['mock-document-classifier'],
      }),
    ).toBe(false);
    expect(
      isSeededProcurementAgent({
        allowedActions: ['purchase:document-classification'],
        vendorAllowlist: ['unregistered-vendor'],
      }),
    ).toBe(false);
  });
});

describe('Finance Agent inference gate', () => {
  const deepseek = { provider: 'deepseek', model: 'deepseek-flash' };

  it('decides only on output from the configured external model', () => {
    expect(financeAgentDecides(deepseek, deepseek)).toBe(true);
    // A swapped model or provider is not what the owner configured.
    expect(financeAgentDecides({ ...deepseek, model: 'other' }, deepseek)).toBe(
      false,
    );
    expect(
      financeAgentDecides({ ...deepseek, provider: 'other' }, deepseek),
    ).toBe(false);
  });

  it('never lets the mock CFO make an automatic decision', () => {
    const mock = { provider: 'mock-cfo', model: 'deterministic-allocation-v1' };
    expect(financeAgentDecides(mock, mock)).toBe(false);
  });
});
