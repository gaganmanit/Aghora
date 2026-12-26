import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { InspectionPlan } from './InspectionPlan';

/** Pass 12, 3.10: a works site offers the checklists of its job's trades. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => setTokens({ accessToken: 't', refreshToken: 'r' }));

const t = (code: string, name: string, stage: string, trade?: string) => ({ id: crypto.randomUUID(), code, name, stage, ...(trade ? { trade } : {}) });
const all = [t('RCC-FTG', 'RCC footing', 'rcc_footing'), t('BRICK', 'Brickwork', 'brickwork'), t('PAINT', 'Painting', 'finishing')];
const jobs = [t('BRICK', 'Brickwork', 'brickwork', 'brickwork'), t('PAINT', 'Painting', 'finishing', 'painting')];
jobs[0]!.id = all[1]!.id;
jobs[1]!.id = all[2]!.id;

it("Use the job's checklists saves the job's trades through the plan", async () => {
  let sent: unknown;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get(`/api/projects/${PROJECT.id}/inspection-plan`, () => HttpResponse.json({ projectId: PROJECT.id, rows: [], suggested: all })),
    http.get(`/api/projects/${PROJECT.id}/inspection-plan/suggested`, () => HttpResponse.json({ projectId: PROJECT.id, trades: ['brickwork', 'painting'], templates: jobs })),
    http.put(`/api/projects/${PROJECT.id}/inspection-plan`, async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({
        projectId: PROJECT.id,
        suggested: [],
        rows: jobs.map((s, i) => ({ id: crypto.randomUUID(), templateId: s.id, code: s.code, templateName: s.name, stage: s.stage, seq: i + 1, stageName: null, inspectionId: null, state: 'not_started', label: 'Not started' })),
      });
    }),
  );
  const { container } = renderWithQuery(<InspectionPlan projectId={PROJECT.id} />);
  expect(await screen.findByText("This job's trades: Brickwork, Painting")).toBeTruthy();
  expect(screen.getByText('Checklists: Brickwork, Painting. None of them holds up the work.')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: "Use the job's checklists" }));
  await waitFor(() => expect(sent).toEqual({ templateIds: [all[1]!.id, all[2]!.id] }));
  expect(await screen.findAllByText('Not started')).toHaveLength(2);
  expectEachMessageOnce(container);
});

it('a site with no works job shows no job checklists', async () => {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get(`/api/projects/${PROJECT.id}/inspection-plan`, () => HttpResponse.json({ projectId: PROJECT.id, rows: [], suggested: all })),
    http.get(`/api/projects/${PROJECT.id}/inspection-plan/suggested`, () => HttpResponse.json({ projectId: PROJECT.id, trades: [], templates: [] })),
  );
  renderWithQuery(<InspectionPlan projectId={PROJECT.id} />);
  expect(await screen.findByText('Choose the checks for this project, in the order they are built')).toBeTruthy();
  expect(screen.queryByRole('button', { name: "Use the job's checklists" })).toBeNull();
});
