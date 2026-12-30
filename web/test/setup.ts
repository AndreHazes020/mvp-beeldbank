// Runs before every test file of the web app: the extra checks for page elements
// (`toBeInTheDocument`, `toHaveAttribute`, ...), and a clean page after each test.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});
