import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => cleanup());

// jsdom has no object URLs; attachment thumbnails need them.
if (!URL.createObjectURL) {
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
}

// jsdom does not implement scrolling; the router calls it on navigation.
window.scrollTo = () => {};
