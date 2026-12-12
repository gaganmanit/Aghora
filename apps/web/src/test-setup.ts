import { afterEach } from 'vitest';
import { cleanup, configure } from '@testing-library/react';

// A full routed render waits for session, project and page requests. Give findBy*
// enough time on a shared runner without sleeping or retrying a failed test.
configure({ asyncUtilTimeout: 3000 });

afterEach(() => cleanup());

// jsdom has no object URLs; attachment thumbnails need them.
if (!URL.createObjectURL) {
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
}

// jsdom does not implement scrolling; the router calls it on navigation.
window.scrollTo = () => {};
