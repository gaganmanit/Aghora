import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { UpdateNotice, announceUpdate } from './UpdateNotice';

it('keeps one update notice in the header without taking focus or submitting an open form', () => {
  let submissions = 0;
  const app = () => (
    <>
      <header>
        <UpdateNotice />
      </header>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submissions++;
        }}
      >
        <input defaultValue="Unsaved quotation note" />
        <button>Save draft</button>
      </form>
    </>
  );
  const { rerender } = render(app());
  const field = screen.getByRole('textbox') as HTMLInputElement;
  field.focus();
  expect(screen.queryByRole('status')).toBeNull();
  act(() => {
    announceUpdate();
    announceUpdate();
  });
  const notice = screen.getByRole('status');
  expect(notice.closest('header')).toBeTruthy();
  expect(notice.textContent).toContain('Save your work');
  expect(notice.textContent).toContain('wait a few seconds');
  expect(notice.classList.contains('print:hidden')).toBe(true);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe('Unsaved quotation note');
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notice' }));
  rerender(app());
  expect(screen.queryByRole('status')).toBeNull();
  expect(field.value).toBe('Unsaved quotation note');
  expect(submissions).toBe(0);
});

it('tracks the extra header height while the notice wraps and releases the offset on dismissal', () => {
  let height = 44;
  let resize = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const measure = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height);
  const offset = () => document.documentElement.style.getPropertyValue('--erp-update-height');
  try {
    announceUpdate();
    render(<UpdateNotice />);
    expect(offset()).toBe('44px');
    height = 78;
    act(() => resize());
    expect(offset()).toBe('78px');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notice' }));
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(offset()).toBe('');
  } finally {
    measure.mockRestore();
    vi.unstubAllGlobals();
  }
});
