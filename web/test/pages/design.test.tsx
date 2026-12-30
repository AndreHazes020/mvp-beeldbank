import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../../src/i18n/index.ts';
import Design from '../../src/pages/Design.tsx';
import { useApp } from '../../src/store/store.ts';

// The page only fetches the map library when its button is pressed; no test presses it.
vi.mock('../../src/map/handle.ts', () => ({ loadMapLibrary: () => Promise.reject(new Error('not in a unit test')) }));

const PARTS = ['colour', 'type', 'shape', 'icon', 'button', 'icon-button', 'badge', 'chip', 'notice', 'skeleton', 'card', 'sheet', 'banner', 'map-library'];

let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  window.history.replaceState(null, '', '/_design');
  act(() => useApp.setState({ lang: 'nl' }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the design page', () => {
  it('shows every component, without a complaint on the console', () => {
    render(<Design />);
    for (const part of PARTS) expect(document.querySelector(`[data-design-section="${part}"]`), part).not.toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it('shows the sheet at its three rests on a phone and as a panel on a desktop', () => {
    render(<Design />);
    for (const rest of ['low', 'half', 'full']) {
      expect(screen.getByRole('region', { name: `Beelden van deze plek (${rest})` })).toHaveAttribute('data-rest', rest);
    }
    expect(screen.getByRole('region', { name: 'Beelden van deze plek (desktop)' })).toHaveAttribute('data-mode', 'desktop');
  });

  it('shows the cards in both looks and the states a picture can be in', () => {
    render(<Design />);
    expect(document.querySelectorAll('.card[data-for-sale="true"]').length).toBeGreaterThan(3);
    expect(document.querySelectorAll('.card[data-for-sale="false"]').length).toBeGreaterThan(3);
    expect(document.querySelectorAll('.card[data-active]').length).toBe(2);
    expect(document.querySelectorAll('.skeleton-card').length).toBeGreaterThan(1);
  });

  it('takes the language from the address and switches at a press', async () => {
    window.history.replaceState(null, '', '/_design?lang=en');
    render(<Design />);
    expect(useApp.getState().lang).toBe('en');
    expect(screen.getAllByText(messages.en['banner.text'] as string).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: 'Nederlands' }));
    expect(screen.getAllByText(messages.nl['banner.text'] as string).length).toBeGreaterThan(0);
    expect(document.documentElement.lang).toBe('nl');
    expect(errors).not.toHaveBeenCalled();
  });
});
