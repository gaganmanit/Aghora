import { randomUUID } from 'node:crypto';
import { test, type Page } from '@playwright/test';
import { localCompany } from './local-company';

export async function materialOrder(page: Page, baseURL?: string) {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires disposable local records.');
  const { request, photo, today } = await localCompany(page, baseURL);
  const id = randomUUID().slice(0, 8).toUpperCase();
  const project = await request('projects', { code: 'RCV-' + id, name: 'Example site ' + id, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23' });
  const item = await request('items', { code: 'CEM-' + id, name: 'Example cement ' + id, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0 });
  const vendor = await request('parties', { type: 'vendor', name: 'Example supplier ' + id, stateCode: '23' });
  const visit = await request('vendors/' + vendor.id + '/verifications', { outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Synthetic fixture' });
  await photo('vendor_verification', visit.id);
  await request('vendor-verifications/' + visit.id + '/record', {});
  const rate = await request<{ id: string; updatedAt: string }>('vendor-items', { vendorId: vendor.id, itemId: item.id, ratePaise: 40000, gstBps: 0, preferredRank: 1, validFrom: today });

  const po = await request('purchase-orders', { vendorId: vendor.id, projectId: project.id, poDate: today,
    lines: [{ itemId: item.id, qty: '10', ratePaise: 40000, gstBps: 0 }] });
  for (const action of ['submit', 'verify', 'approve']) await request('purchase-orders/' + po.id + '/' + action, {});

  return { request, today, photo, item, po, project, id, vendor, rate };
}
