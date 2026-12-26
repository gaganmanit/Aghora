import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { PlacePicker, PlacesCard } from './PlacesCard';

/** Pass 11, 4.4 (research QA1): pick a place, or Other with typed text. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => setTokens({ accessToken: 't', refreshToken: 'r' }));

const place = (name: string) => ({ id: crypto.randomUUID(), projectId: PROJECT.id, name, floor: null, sort: 0, active: true });
const kitchen = place('Ground floor, Kitchen');

function Picker({ seen }: { seen: Array<{ placeId: string | null; location: string }> }) {
  const [v, setV] = useState({ placeId: null as string | null, location: '' });
  return (
    <PlacePicker
      projectId={PROJECT.id}
      placeId={v.placeId}
      location={v.location}
      onChange={(n) => {
        seen.push(n);
        setV(n);
      }}
      label="Room or area"
      placeholder="e.g. Master bathroom"
    />
  );
}

describe('places', () => {
  it('a place picked sends its id and name; Other keeps the typed text', async () => {
    server.use(http.get(`/api/projects/${PROJECT.id}/places`, () => HttpResponse.json([kitchen, place('Terrace')])));
    const seen: Array<{ placeId: string | null; location: string }> = [];
    renderWithQuery(<Picker seen={seen} />);
    const select = await screen.findByRole('combobox', { name: 'Room or area' });
    await waitFor(() => expect(screen.getByRole('option', { name: 'Terrace' })).toBeTruthy());
    await userEvent.selectOptions(select, kitchen.id);
    expect(seen.at(-1)).toEqual({ placeId: kitchen.id, location: 'Ground floor, Kitchen' });
    await userEvent.selectOptions(select, 'other');
    await userEvent.type(screen.getByLabelText('Where, in your words'), 'Near the tank');
    expect(seen.at(-1)).toEqual({ placeId: null, location: 'Near the tank' });
  });

  it('no list: the typed box alone', async () => {
    server.use(http.get(`/api/projects/${PROJECT.id}/places`, () => HttpResponse.json([])));
    renderWithQuery(<Picker seen={[]} />);
    expect((await screen.findByLabelText('Room or area')).tagName).toBe('INPUT');
  });

  it('the manager fills the list from the booked floors', async () => {
    let filled = 0;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('manager'))),
      http.get(`/api/projects/${PROJECT.id}/places`, () => HttpResponse.json(filled ? [kitchen] : [])),
      http.post(`/api/projects/${PROJECT.id}/places/fill`, () => {
        filled += 1;
        return HttpResponse.json({ added: 1, places: [kitchen] });
      }),
    );
    const { container } = renderWithQuery(<PlacesCard projectId={PROJECT.id} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Fill from the booked floors' }));
    expect(await screen.findByText('Ground floor, Kitchen')).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
