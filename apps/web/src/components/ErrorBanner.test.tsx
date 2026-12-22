import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../api';
import { expectEachMessageOnce } from '../test-utils';
import { ErrorBanner } from './ErrorBanner';

describe('ErrorBanner', () => {
  it('hides the banner when the body explains the same error', () => {
    render(<ErrorBanner error={new ApiError(409, 'ATTENDANCE_CHANGED', 'Someone else changed this attendance sheet while you had it open.')} shownBelow={['ATTENDANCE_CHANGED']} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('still shows other errors', () => {
    render(<ErrorBanner error={new ApiError(0, 'NETWORK', 'We could not reach the server.')} shownBelow={['ATTENDANCE_CHANGED']} />);
    expect(screen.getByRole('alert').textContent).toBe('We could not reach the server.');
  });
});

describe('expectEachMessageOnce', () => {
  it('fails when a banner and the body say the same thing', () => {
    const { container } = render(
      <div>
        <div role="alert">Someone else changed this sheet. Look at the latest sheet.</div>
        <p className="recovery">Someone else changed this sheet. Look at the latest sheet.</p>
      </div>,
    );
    expect(() => expectEachMessageOnce(container)).toThrow();
  });

  it('passes for different messages, short labels and a message inside its own alert', () => {
    const { container } = render(
      <div>
        <div role="alert"><p className="recovery">Someone else changed this sheet. Look at the latest sheet.</p></div>
        <div role="status">Saved</div>
        <div role="status">Saved</div>
        <p className="recovery">We could not check the saved sheet. Try again.</p>
      </div>,
    );
    expectEachMessageOnce(container);
  });
});
