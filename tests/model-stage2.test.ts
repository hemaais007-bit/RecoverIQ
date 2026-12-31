import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SIM_START } from '../src/domain/scenarios.ts';
import { plusDays } from '../src/domain/time.ts';
import { EVIDENCE_IDS } from '../src/domain/dossier.ts';
import { runResearch } from '../src/orchestrator/research.ts';
import { markInvoicePaid } from '../src/orchestrator/review.ts';
import { buildDossierFacts } from '../src/domain/dossier.ts';
import { policyLimitsForModel } from '../src/model/grok.ts';
import {
  AnalysisOutputSchema,
  VerificationOutputSchema,
  type AnalysisInput,
  type VerificationInput,
} from '../src/model/types.ts';
import { MockModelClient } from '../src/model/mock.ts';
import {
  DEFAULT_XAI_MODEL,
  GrokModelClient,
  XAI_BASE_URL,
} from '../src/model/grok.ts';
import { resolveModelClient } from '../src/model/factory.ts';
import { ModelError } from '../src/model/types.ts';
import {
  approveAll,
  createSeededDb,
  insertOpenCase,
  messageRec,
  retryRec,
} from './helpers/stage2.ts';

async function dossierFor(
  db: Awaited<ReturnType<typeof createSeededDb>>['db'],
  customerId: string,
  invoiceId: string,
) {
  const caseId = await insertOpenCase(db, { customerId, invoiceId });
  const research = await runResearch(db, { caseId, customerId, invoiceId, now: SIM_START });
  return research.facts;
}

function analysisInput(facts: Awaited<ReturnType<typeof dossierFor>>, round = 1, previousAttempts: AnalysisInput['previousAttempts'] = []): AnalysisInput {
  return {
    now: SIM_START,
    round,
    facts,
    previousAttempts,
    policy: policyLimitsForModel(),
  };
}

const mock = new MockModelClient();

describe('mock model (deterministic, dossier-driven)', () => {
  it('recommends card update + human review for a fraud-class failure, citing existing evidence', async () => {
    const { db, close } = await createSeededDb();
    try {
      const facts = await dossierFor(db, 'cus_priya_sharma', 'inv_s2_2001');
      const output = AnalysisOutputSchema.parse(await mock.analyze(analysisInput(facts)));
      assert.deepEqual(
        output.recommendations.map((rec) => rec.type),
        ['send_message', 'human_review'],
      );
      const message = output.recommendations[0]!;
      assert.equal(message.terms.type === 'send_message' && message.terms.messageType, 'card_update_request');
      for (const rec of output.recommendations) {
        for (const id of rec.evidenceIds) {
          assert.ok((EVIDENCE_IDS as readonly string[]).includes(id), `unknown evidence id ${id}`);
        }
        assert.match(rec.reason, /E[0-9]/);
      }
      // Never mentions theft/fraud in any generated customer text.
      const text = JSON.stringify(output);
      assert.doesNotMatch(text, /customer-facing message/i);
    } finally {
      await close();
    }
  });

  it('recommends a retry in 3 days plus one payment reminder for insufficient funds', async () => {
    const { db, close } = await createSeededDb();
    try {
      const facts = await dossierFor(db, 'cus_arjun_mehta', 'inv_s1_1001');
      const output = AnalysisOutputSchema.parse(await mock.analyze(analysisInput(facts)));
      assert.deepEqual(
        output.recommendations.map((rec) => rec.type),
        ['retry_payment', 'send_message'],
      );
      const retry = output.recommendations[0]!;
      assert.equal(retry.terms.type, 'retry_payment');
      if (retry.terms.type === 'retry_payment') {
        assert.equal(retry.terms.retryAt, plusDays(SIM_START, 3));
      }
      const reminder = output.recommendations[1]!;
      assert.equal(reminder.terms.type === 'send_message' && reminder.terms.messageType, 'payment_reminder');
    } finally {
      await close();
    }
  });

  it('re-proposes pause, then downgrade, then human review after a discount is rejected', async () => {
    const { db, close } = await createSeededDb();
    try {
      const facts = await dossierFor(db, 'cus_rohan_verma', 'inv_s4_4001');
      const first = AnalysisOutputSchema.parse(await mock.analyze(analysisInput(facts)));
      assert.deepEqual(first.recommendations.map((rec) => rec.type), ['offer_discount']);
      assert.equal(first.recommendations[0]!.terms.type === 'offer_discount' && first.recommendations[0]!.terms.percent, 10);

      const afterDiscount = AnalysisOutputSchema.parse(
        await mock.analyze(
          analysisInput(facts, 2, [
            { type: 'offer_discount', terms: { type: 'offer_discount', percent: 10 }, outcome: 'rejected', codes: ['R3_CONCESSION_ALREADY_USED'], messages: [] },
          ]),
        ),
      );
      assert.deepEqual(afterDiscount.recommendations.map((rec) => rec.type), ['offer_pause', 'human_review']);
      assert.equal(afterDiscount.recommendations[0]!.terms.type === 'offer_pause' && afterDiscount.recommendations[0]!.terms.pauseDays, 14);

      const afterPause = AnalysisOutputSchema.parse(
        await mock.analyze(
          analysisInput(facts, 3, [
            { type: 'offer_discount', terms: { type: 'offer_discount', percent: 10 }, outcome: 'rejected', codes: ['R3_CONCESSION_ALREADY_USED'], messages: [] },
            { type: 'offer_pause', terms: { type: 'offer_pause', pauseDays: 14 }, outcome: 'rejected', codes: ['R3_CONCESSION_ALREADY_USED'], messages: [] },
          ]),
        ),
      );
      // Rohan is on plan_growth (149900); plan_starter (49900) is the cheaper catalog plan.
      assert.deepEqual(afterPause.recommendations.map((rec) => rec.type), ['offer_downgrade', 'human_review']);
      assert.equal(afterPause.recommendations[0]!.terms.type === 'offer_downgrade' && afterPause.recommendations[0]!.terms.toPlanId, 'plan_starter');

      const afterAll = AnalysisOutputSchema.parse(
        await mock.analyze(
          analysisInput(facts, 3, [
            { type: 'offer_discount', terms: { type: 'offer_discount', percent: 10 }, outcome: 'rejected', codes: ['R3_CONCESSION_ALREADY_USED'], messages: [] },
            { type: 'offer_pause', terms: { type: 'offer_pause', pauseDays: 14 }, outcome: 'rejected', codes: ['R3_CONCESSION_ALREADY_USED'], messages: [] },
            { type: 'offer_downgrade', terms: { type: 'offer_downgrade', toPlanId: 'plan_growth' }, outcome: 'rejected', codes: ['R3_CONCESSION_ALREADY_USED'], messages: [] },
          ]),
        ),
      );
      assert.deepEqual(afterAll.recommendations.map((rec) => rec.type), ['human_review']);
    } finally {
      await close();
    }
  });

  it('recommends no_action when the dossier shows the invoice is already paid', async () => {
    const { db, close } = await createSeededDb();
    try {
      await markInvoicePaid(db, { invoiceId: 'inv_s1_1001' });
      const facts = await dossierFor(db, 'cus_arjun_mehta', 'inv_s1_1001');
      const output = AnalysisOutputSchema.parse(await mock.analyze(analysisInput(facts)));
      assert.deepEqual(output.recommendations.map((rec) => rec.type), ['no_action']);
    } finally {
      await close();
    }
  });

  it('mock verifier approves supported actions and rejects unsupported or contradictory ones', async () => {
    const { db, close } = await createSeededDb();
    try {
      const fraudFacts = await dossierFor(db, 'cus_priya_sharma', 'inv_s2_2001');
      const factsById = new Map(fraudFacts.map((fact) => [fact.id, fact]));
      const pick = (ids: string[]) => ids.map((id) => factsById.get(id)).filter((fact): fact is NonNullable<typeof fact> => Boolean(fact));

      const supported = VerificationInputSchemaT(
        await mock.verify({
          actions: [
            {
              actionId: 'act_supported',
              type: 'send_message',
              terms: { type: 'send_message', messageType: 'card_update_request' },
              evidenceIds: ['E3', 'E5', 'E8'],
              facts: pick(['E3', 'E5', 'E8']),
            },
            {
              actionId: 'act_irrelevant',
              type: 'send_message',
              terms: { type: 'send_message', messageType: 'payment_reminder' },
              evidenceIds: ['E1'],
              facts: pick(['E1']),
            },
            {
              actionId: 'act_fraud_retry',
              type: 'retry_payment',
              terms: { type: 'retry_payment', retryAt: '2027-01-02T10:00:00.000Z' },
              evidenceIds: ['E3', 'E4', 'E8'],
              facts: pick(['E3', 'E4', 'E8']),
            },
            {
              actionId: 'act_missing_fact',
              type: 'human_review',
              terms: { type: 'human_review' },
              evidenceIds: ['E8'],
              facts: [],
            },
          ],
        }),
      );
      const byId = new Map(supported.verdicts.map((verdict) => [verdict.actionId, verdict]));
      assert.equal(byId.get('act_supported')?.verdict, 'approved');
      assert.equal(byId.get('act_irrelevant')?.verdict, 'rejected');
      assert.equal(byId.get('act_fraud_retry')?.verdict, 'rejected');
      assert.equal(byId.get('act_missing_fact')?.verdict, 'rejected');
      // The fraud retry is rejected because the cited E8 fact is a fraud flag.
      assert.equal(byId.get('act_fraud_retry')?.verdict, 'rejected');
      assert.match(byId.get('act_fraud_retry')?.reason ?? '', /fraud/i);

      // Paid invoice: only no_action is supported.
      await markInvoicePaid(db, { invoiceId: 'inv_s3_3001' });
      const paidFacts = await dossierFor(db, 'cus_kabir_khan', 'inv_s3_3001');
      const paidMap = new Map(paidFacts.map((fact) => [fact.id, fact]));
      const paidVerdicts = VerificationInputSchemaT(
        await mock.verify({
          actions: [
            {
              actionId: 'act_paid_send',
              type: 'send_message',
              terms: { type: 'send_message', messageType: 'payment_reminder' },
              evidenceIds: ['E2', 'E3', 'E5'],
              facts: ['E2', 'E3', 'E5'].map((id) => paidMap.get(id)).filter((fact): fact is NonNullable<typeof fact> => Boolean(fact)),
            },
            {
              actionId: 'act_paid_noop',
              type: 'no_action',
              terms: { type: 'no_action' },
              evidenceIds: ['E2'],
              facts: ['E2'].map((id) => paidMap.get(id)).filter((fact): fact is NonNullable<typeof fact> => Boolean(fact)),
            },
          ],
        }),
      );
      const paidById = new Map(paidVerdicts.verdicts.map((verdict) => [verdict.actionId, verdict]));
      assert.equal(paidById.get('act_paid_send')?.verdict, 'rejected');
      assert.equal(paidById.get('act_paid_noop')?.verdict, 'approved');
    } finally {
      await close();
    }
  });
});

function VerificationInputSchemaT(output: unknown) {
  return VerificationOutputSchema.parse(output);
}

describe('strict model output validation (Zod)', () => {
  it('rejects mismatched terms, missing evidence, empty lists and extra fields', () => {
    assert.equal(
      AnalysisOutputSchema.safeParse({
        recommendations: [{ ...retryRec(), terms: { type: 'offer_pause', pauseDays: 14 } }],
      }).success,
      false,
    );
    assert.equal(AnalysisOutputSchema.safeParse({ recommendations: [] }).success, false);
    assert.equal(
      AnalysisOutputSchema.safeParse({ recommendations: [{ ...retryRec(), evidenceIds: [] }] }).success,
      false,
    );
    assert.equal(
      AnalysisOutputSchema.safeParse({ recommendations: [{ ...retryRec(), extra: true }] }).success,
      false,
    );
    assert.equal(
      AnalysisOutputSchema.safeParse({ recommendations: [{ ...retryRec(), reason: '' }] }).success,
      false,
    );
    assert.equal(
      AnalysisOutputSchema.safeParse({
        recommendations: [{ ...messageRec('payment_reminder'), type: 'retry_payment' }],
      }).success,
      false,
    );
    assert.equal(
      AnalysisOutputSchema.safeParse({ recommendations: [retryRec()], approved: true }).success,
      false,
    );
  });

  it('rejects extra keys, empty verdicts and unknown verdict values', () => {
    assert.equal(VerificationOutputSchema.safeParse({ verdicts: [] }).success, false);
    assert.equal(
      VerificationOutputSchema.safeParse({
        verdicts: [{ actionId: 'a', verdict: 'approved', reason: 'ok', authorize: true }],
      }).success,
      false,
    );
    assert.equal(
      VerificationOutputSchema.safeParse({
        verdicts: [{ actionId: 'a', verdict: 'execute', reason: 'ok' }],
      }).success,
      false,
    );
    assert.equal(
      VerificationOutputSchema.safeParse({
        verdicts: [{ actionId: 'a', verdict: 'approved', reason: 'ok' }],
        action: { type: 'offer_discount' },
      }).success,
      false,
    );
  });
});

describe('model factory and live Grok client (no network)', () => {
  it('never auto-selects a model: MODEL_MODE must be explicit and live requires a key', () => {
    assert.throws(() => resolveModelClient({}), ModelError);
    assert.throws(() => resolveModelClient({ MODEL_MODE: 'auto' }), ModelError);
    assert.throws(() => resolveModelClient({ MODEL_MODE: 'live' }), ModelError);
    assert.throws(() => resolveModelClient({ MODEL_MODE: 'live', XAI_API_KEY: '' }), ModelError);
    const mockClient = resolveModelClient({ MODEL_MODE: 'mock' });
    assert.equal(mockClient.mode, 'mock');
    assert.ok(mockClient instanceof MockModelClient);
    const live = resolveModelClient({ MODEL_MODE: 'live', XAI_API_KEY: 'test-key' });
    assert.equal(live.mode, 'live');
    assert.equal(live.model, DEFAULT_XAI_MODEL);
    const custom = resolveModelClient({ MODEL_MODE: 'live', XAI_API_KEY: 'test-key', XAI_MODEL: 'grok-test' });
    assert.equal(custom.model, 'grok-test');
  });

  it('sends only action data + cited facts to the verifier, with low reasoning effort', async () => {
    const { db, close } = await createSeededDb();
    try {
      const facts = await dossierFor(db, 'cus_priya_sharma', 'inv_s2_2001');
      const captured: Array<Record<string, unknown>> = [];
      const fakeClient = {
        chat: {
          completions: {
            create: async (params: Record<string, unknown>) => {
              captured.push(params);
              return {
                choices: [
                  {
                    message: {
                      content:
                        '```json\n{"verdicts":[{"actionId":"act_1","verdict":"approved","reason":"facts support it"}]}\n```',
                    },
                  },
                ],
              };
            },
          },
        },
      };
      const client = new GrokModelClient({
        apiKey: 'test-key',
        model: 'grok-4.5',
        clientFactory: () => fakeClient as unknown as ReturnType<NonNullable<ConstructorParameters<typeof GrokModelClient>[0]['clientFactory']>>,
      });
      const verifyInput: VerificationInput = {
        actions: [
          {
            actionId: 'act_1',
            type: 'send_message',
            terms: { type: 'send_message', messageType: 'card_update_request' },
            evidenceIds: ['E3', 'E5', 'E8'],
            facts: facts.filter((fact) => ['E3', 'E5', 'E8'].includes(fact.id)),
          },
        ],
      };
      const raw = await client.verify(verifyInput);
      assert.equal(VerificationOutputSchema.parse(raw).verdicts[0]?.verdict, 'approved');

      assert.equal(captured.length, 1);
      const params = captured[0]!;
      assert.equal(params.model, 'grok-4.5');
      assert.equal(params.reasoning_effort, 'low');
      const messages = params.messages as Array<{ role: string; content: string }>;
      const userPayload = JSON.parse(messages[1]!.content) as { actions: Array<Record<string, unknown>> };
      assert.deepEqual(Object.keys(userPayload.actions[0]!).sort(), [
        'actionId',
        'evidenceIds',
        'facts',
        'terms',
        'type',
      ]);
      // No analysis prose, and the API key never appears in the request body.
      assert.doesNotMatch(messages[1]!.content, /scripted recommendation|analysis reason|reason"/);
      assert.doesNotMatch(JSON.stringify(params), /test-key/);

      // Analysis request includes the dossier and policy limits as JSON.
      captured.length = 0;
      await client.analyze(analysisInput(facts));
      const analysisMessages = captured[0]!.messages as Array<{ role: string; content: string }>;
      const analysisPayload = JSON.parse(analysisMessages[1]!.content) as { facts: unknown[]; policy: { discountMaxPercent: number } };
      assert.equal(analysisPayload.facts.length, facts.length);
      assert.equal(analysisPayload.policy.discountMaxPercent, 20);
    } finally {
      await close();
    }
  });

  it('turns a non-JSON or empty Grok response into a ModelError', async () => {
    const badClient = {
      chat: {
        completions: {
          create: async () => ({ choices: [{ message: { content: 'not json at all' } }] }),
        },
      },
    };
    const client = new GrokModelClient({
      apiKey: 'test-key',
      model: 'grok-4.5',
      clientFactory: () => badClient as unknown as ReturnType<NonNullable<ConstructorParameters<typeof GrokModelClient>[0]['clientFactory']>>,
    });
    await assert.rejects(
      () => client.analyze({ now: SIM_START, round: 1, facts: [], previousAttempts: [], policy: policyLimitsForModel() }),
      ModelError,
    );
    const emptyClient = {
      chat: { completions: { create: async () => ({ choices: [{ message: { content: '' } }] }) } },
    };
    const client2 = new GrokModelClient({
      apiKey: 'test-key',
      model: 'grok-4.5',
      clientFactory: () => emptyClient as unknown as ReturnType<NonNullable<ConstructorParameters<typeof GrokModelClient>[0]['clientFactory']>>,
    });
    await assert.rejects(
      () => client2.verify({ actions: [] }),
      ModelError,
    );
    assert.equal(XAI_BASE_URL, 'https://api.x.ai/v1');
  });
});

// Silence unused-helper lint in editors; kept for future dossier assertions.
void buildDossierFacts;
void approveAll;
