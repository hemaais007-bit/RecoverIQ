import { z } from 'zod';
import { SCENARIO_KEYS } from '../domain/scenarios.ts';

export const CaseIdInput = z.object({ caseId: z.string().trim().min(1).max(80) });
export const InvoiceIdInput = z.object({ invoiceId: z.string().trim().min(1).max(80) });
export const ActionIdInput = z.object({ actionId: z.string().trim().min(1).max(80) });
export const DecideTaskInput = z.object({
  taskId: z.string().trim().min(1).max(80),
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(500).optional(),
});
export const RunScenarioInput = z.object({
  scenarioKey: z.enum(SCENARIO_KEYS),
  injectUnsafe: z.boolean().optional(),
});
export const CaseWorkspaceInput = z.object({
  caseId: z.string().trim().min(1).max(80).optional(),
});
export const LoginInput = z.object({ password: z.string().min(1).max(200) });
