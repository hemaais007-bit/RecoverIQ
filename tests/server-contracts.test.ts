import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ActionIdInput,
  CaseIdInput,
  CaseWorkspaceInput,
  DecideTaskInput,
  InvoiceIdInput,
  LoginInput,
  RunScenarioInput,
} from '../src/server/contracts.ts';
import { DEMO_OPERATOR } from '../src/domain/demo.ts';

describe('server function input contracts', () => {
  it('trims ids and rejects empty or overlong ids', () => {
    assert.equal(CaseIdInput.parse({ caseId: '  case_1  ' }).caseId, 'case_1');
    assert.equal(InvoiceIdInput.parse({ invoiceId: ' inv_1 ' }).invoiceId, 'inv_1');
    assert.equal(ActionIdInput.parse({ actionId: 'act_1' }).actionId, 'act_1');
    assert.throws(() => CaseIdInput.parse({ caseId: '' }));
    assert.throws(() => InvoiceIdInput.parse({ invoiceId: '   ' }));
    assert.throws(() => ActionIdInput.parse({ actionId: 'x'.repeat(81) }));
  });

  it('strips caller-supplied operator fields and validates decisions', () => {
    const parsed = DecideTaskInput.parse({
      taskId: 'task_1',
      decision: 'approved',
      reason: 'looks right',
      decidedBy: 'attacker@example.com',
    });
    assert.equal('decidedBy' in parsed, false);
    assert.deepEqual(parsed, { taskId: 'task_1', decision: 'approved', reason: 'looks right' });
    assert.equal(DEMO_OPERATOR, 'ops@recoveriq.demo');
    assert.throws(() => DecideTaskInput.parse({ taskId: 'task_1', decision: 'maybe' }));
    assert.throws(() => DecideTaskInput.parse({ taskId: 'task_1', decision: 'approved', reason: 'x'.repeat(501) }));
  });

  it('validates scenario keys and optional injection flag', () => {
    assert.deepEqual(RunScenarioInput.parse({ scenarioKey: 'high_value_review', injectUnsafe: false }), {
      scenarioKey: 'high_value_review',
      injectUnsafe: false,
    });
    assert.equal(RunScenarioInput.parse({ scenarioKey: 'billing_timeout' }).injectUnsafe, undefined);
    assert.throws(() => RunScenarioInput.parse({ scenarioKey: 'unknown_scenario' }));
    assert.throws(() => RunScenarioInput.parse({ scenarioKey: 'stolen_card', injectUnsafe: 'yes' }));
  });

  it('validates optional case workspace selection and login input', () => {
    assert.deepEqual(CaseWorkspaceInput.parse({}), {});
    assert.equal(CaseWorkspaceInput.parse({ caseId: ' case_1 ' }).caseId, 'case_1');
    assert.throws(() => CaseWorkspaceInput.parse({ caseId: '' }));
    assert.deepEqual(LoginInput.parse({ password: 'secret', extra: 'ignored' }), { password: 'secret' });
    assert.throws(() => LoginInput.parse({ password: '' }));
    assert.throws(() => LoginInput.parse({ password: 'x'.repeat(201) }));
  });
});
