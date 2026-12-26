import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { InspectionPlan } from './InspectionPlan';

/** Pass 11, 4.5 (research QA2): the checks to do on a site, in build order. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => setTokens({ accessToken: 't', refreshToken: 'r' }));

const t = (code: string, name: string, stage: string) => ({ id: crypto.randomUUID(), code, name, stage });
const suggested = [t('RCC-FTG', 'RCC footing', 'rcc_footing'), t('RCC-COL', 'RCC column', 'rcc_column'), t('BRICK', 'Brickwork', 'brickwork')];

describe('InspectionPlan', () => {
  it('a site with no plan offers the checks preselected in build order, and saves them', async () => {
    let sent: unknown;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('manager'))),
      http.get(`/api/projects/${PROJECT.id}/inspection-plan`, () => HttpResponse.json({ projectId: PROJECT.id, rows: [], suggested })),
      http.put(`/api/projects/${PROJECT.id}/inspection-plan`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({
          projectId: PROJECT.id,
          suggested: [],
          rows: suggested.slice(0, 2).map((s, i) => ({ id: crypto.randomUUID(), templateId: s.id, code: s.code, templateName: s.name, stage: s.stage, seq: i + 1, stageName: null, inspectionId: null, state: 'not_started', label: 'Not started' })),
        });
      }),
    );
    const { container } = renderWithQuery(<InspectionPlan projectId={PROJECT.id} />);
    expect(await screen.findByText('Choose the checks for this project, in the order they are built')).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: /Brickwork/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save the plan' }));
    await waitFor(() => expect(sent).toEqual({ templateIds: [suggested[0]!.id, suggested[1]!.id] }));
    expect(await screen.findAllByText('Not started')).toHaveLength(2);
    expectEachMessageOnce(container);
  });

  it('a supervisor sees the plan and cannot change it', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('supervisor'))),
      http.get(`/api/projects/${PROJECT.id}/inspection-plan`, () =>
        HttpResponse.json({ projectId: PROJECT.id, suggested: [], rows: [{ id: crypto.randomUUID(), templateId: suggested[0]!.id, code: 'RCC-FTG', templateName: 'RCC footing', stage: 'rcc_footing', seq: 1, stageName: 'Plinth', inspectionId: crypto.randomUUID(), state: 'started', label: 'Started 8 Dec 2026' }] }),
      ),
    );
    renderWithQuery(<InspectionPlan projectId={PROJECT.id} />);
    expect(await screen.findByText('Started 8 Dec 2026')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  });
});
