import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App.tsx';
import { useSheet } from '../src/components/Sheet.tsx';
import { applySettings, DEFAULT_SETTINGS } from '../src/data/settings.ts';
import { useApp } from '../src/store/store.ts';

beforeEach(() => {
  // The page has no `/data/settings.json` here: the fall-back settings stay.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('not here', { status: 404 })));
  act(() => {
    useApp.setState({ lang: 'nl', place: null, imageId: null });
    useSheet.setState({ rest: 'low' });
    applySettings(DEFAULT_SETTINGS);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Makes the test window answer the question "at least 900 px wide?" the way a desktop or a phone does. */
function windowIs(width: 'wide' | 'narrow'): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width') && width === 'wide',
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function slot(name: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-slot="${name}"]`);
  if (found === null) throw new Error(`no slot "${name}" on the page`);
  return found;
}

describe('App', () => {
  it('shows the banner, the name from the settings and the language switch', async () => {
    render(<App />);
    expect(slot('banner')).toHaveTextContent('Prototype, alleen testbestellingen, niet verbonden aan het Stadsarchief Amsterdam');
    expect(within(slot('header')).getByRole('link', { name: 'Working title' })).toBeInTheDocument();
    const switcher = within(slot('header')).getByRole('group', { name: 'Taal' });
    expect(within(switcher).getByRole('button', { name: /Nederlands/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(switcher).getByRole('button', { name: /English/ })).toHaveAttribute('aria-pressed', 'false');
    await screen.findByText('map');
  });

  it('takes a new name as soon as the settings carry one', async () => {
    render(<App />);
    act(() => applySettings({ ...DEFAULT_SETTINGS, name: 'Another name' }));
    expect(within(slot('header')).getByRole('link', { name: 'Another name' })).toBeInTheDocument();
    expect(document.title).toBe('Another name');
    await screen.findByText('map');
  });

  it('has a place for every feature, each with its name for screen readers', async () => {
    render(<App />);
    expect(slot('search')).toHaveTextContent('search');
    expect(slot('search')).toHaveAttribute('aria-label', 'Zoeken');
    expect(slot('timebar')).toHaveTextContent('timebar');
    expect(slot('timebar')).toHaveAttribute('aria-label', 'Tijdbalk');
    expect(slot('map')).toHaveAttribute('data-map-area');
    expect(slot('map')).toHaveTextContent('pins');
    // The map feature comes in a script of its own, after the rest of the page.
    expect(await within(slot('map')).findByText('map')).toBeInTheDocument();
  });

  it('switches every text to the other language', async () => {
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: /English/ }));
    expect(useApp.getState().lang).toBe('en');
    expect(slot('banner')).toHaveTextContent('Prototype, test orders only, not affiliated with the Stadsarchief Amsterdam');
    expect(screen.getByRole('group', { name: 'Language' })).toBeInTheDocument();
    expect(slot('search')).toHaveAttribute('aria-label', 'Search');
    await screen.findByText('map');
  });

  it('shows the list of images only once a place is chosen, with the place for filters at its top', async () => {
    render(<App />);
    expect(document.querySelector('[data-slot="results"]')).toBeNull();
    act(() => useApp.getState().setPlace({ type: 'street', slug: 'lindengracht' }));
    const results = screen.getByRole('region', { name: 'Beelden van deze plek' });
    expect(results).toHaveAttribute('data-slot', 'results');
    expect(results).toHaveTextContent('results');
    expect(within(results).getByText('results head').closest('[data-slot="filters"]')).not.toBeNull();
    await screen.findByText('map');
  });

  it('shows the image page only while an image is open', async () => {
    render(<App />);
    expect(slot('image')).toBeEmptyDOMElement();
    act(() => useApp.getState().openImage('abc'));
    // The image page comes in a script of its own too.
    expect(await within(slot('image')).findByText('image')).toBeInTheDocument();
    await screen.findByText('map');
  });

  it('brings the visitor back to the start through the name', async () => {
    render(<App />);
    act(() => {
      useApp.getState().setPlace({ type: 'street', slug: 'lindengracht' });
      useApp.getState().openImage('abc');
    });
    await userEvent.click(within(slot('header')).getByRole('link', { name: 'Working title' }));
    expect(useApp.getState().place).toBeNull();
    expect(useApp.getState().imageId).toBeNull();
    await screen.findByText('map');
  });

  it('lays the parts out for a desktop in a wide window', async () => {
    windowIs('wide');
    render(<App />);
    act(() => useApp.getState().setPlace({ type: 'street', slug: 'lindengracht' }));
    expect(document.querySelector('.app')).toHaveAttribute('data-size', 'desktop');
    expect(slot('search')).not.toHaveAttribute('data-map-cover');
    expect(slot('search').parentElement).toHaveAttribute('data-map-cover', 'left');
    expect(slot('timebar')).toHaveAttribute('data-map-cover', 'bottom');
    const results = screen.getByRole('region', { name: 'Beelden van deze plek' });
    expect(results).toHaveAttribute('data-mode', 'desktop');
    expect(results).not.toHaveAttribute('data-map-cover');
    await screen.findByText('map');
  });

  it('lays the parts out for a phone in a narrow window, and tells the map which sides are covered', async () => {
    windowIs('narrow');
    render(<App />);
    act(() => useApp.getState().setPlace({ type: 'street', slug: 'lindengracht' }));
    expect(document.querySelector('.app')).toHaveAttribute('data-size', 'phone');
    expect(slot('search')).toHaveAttribute('data-map-cover', 'top');
    expect(slot('search').parentElement).not.toHaveAttribute('data-map-cover');
    expect(slot('timebar')).not.toHaveAttribute('data-map-cover');
    const results = screen.getByRole('region', { name: 'Beelden van deze plek' });
    expect(results).toHaveAttribute('data-mode', 'phone');
    expect(results).toHaveAttribute('data-map-cover', 'bottom');
    await screen.findByText('map');
  });
});
