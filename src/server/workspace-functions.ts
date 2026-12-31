import { createServerFn } from '@tanstack/react-start';
import {
  getApprovalsData,
  getAuditData,
  getCaseWorkspace,
  getCustomersData,
  getDashboardData,
  getPaymentsData,
  getSettingsData,
  getShellData,
} from './workspace.ts';
import { getServerDb } from './db.server.ts';
import { assertAccess } from './auth.server.ts';
import { CaseWorkspaceInput } from './contracts.ts';

export const getShellDataFn = createServerFn({ method: 'GET' }).handler(async () => {
  await assertAccess();
  const db = await getServerDb();
  return getShellData(db);
});

export const getDashboardFn = createServerFn({ method: 'GET' }).handler(async () => {
  await assertAccess();
  const db = await getServerDb();
  return getDashboardData(db);
});

export const getApprovalsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await assertAccess();
  const db = await getServerDb();
  return getApprovalsData(db);
});

export const getCustomersFn = createServerFn({ method: 'GET' }).handler(async () => {
  await assertAccess();
  const db = await getServerDb();
  return getCustomersData(db);
});

export const getPaymentsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await assertAccess();
  const db = await getServerDb();
  return getPaymentsData(db);
});

export const getAuditFn = createServerFn({ method: 'GET' }).handler(async () => {
  await assertAccess();
  const db = await getServerDb();
  return getAuditData(db);
});

export const getSettingsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await assertAccess();
  const db = await getServerDb();
  return getSettingsData(db);
});

export const getCaseWorkspaceFn = createServerFn({ method: 'GET' })
  .validator((input: unknown) => CaseWorkspaceInput.parse(input ?? {}))
  .handler(async ({ data }) => {
    await assertAccess();
    const db = await getServerDb();
    return getCaseWorkspace(db, data.caseId);
  });
