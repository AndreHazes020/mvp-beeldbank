import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { restAfterDrag, Sheet, useSheet } from '../../src/components/Sheet.tsx';
import { useApp } from '../../src/store/store.ts';

beforeEach(() => {
  act(() => {
    useApp.setState({ lang: 'nl' });
    useSheet.setState({ rest: 'low' });
  });
});

function phoneSheet(extra: Partial<Parameters<typeof Sheet>[0]> = {}) {
  return render(
    <Sheet label="Beelden van deze plek" mode="phone" head={<p>15 beelden op of bij Lindengracht 93</p>} {...extra}>
      <a href="/nl/?i=abc">Een kaart</a>
    </Sheet>,
  );
}

describe('Sheet on a phone', () => {
  it('is a named part of the page that starts at its low rest', () => {
    phoneSheet();
    const sheet = screen.getByRole('region', { name: 'Beelden van deze plek' });
    expect(sheet).toHaveAttribute('data-mode', 'phone');
    expect(sheet).toHaveAttribute('data-rest', 'low');
    expect(sheet).toHaveAttribute('data-map-cover', 'bottom');
    expect(screen.getByText('15 beelden op of bij Lindengracht 93')).toBeInTheDocument();
  });

  it('goes up a rest at each press of its handle, and back down from the top', async () => {
    phoneSheet();
    const sheet = screen.getByRole('region', { name: 'Beelden van deze plek' });
    const handle = screen.getByRole('button', { name: 'Toon meer van de lijst' });
    expect(handle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(handle);
    expect(sheet).toHaveAttribute('data-rest', 'half');
    expect(handle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(handle);
    expect(sheet).toHaveAttribute('data-rest', 'full');
    expect(handle).toHaveAccessibleName('Toon minder van de lijst');
    await userEvent.click(handle);
    expect(sheet).toHaveAttribute('data-rest', 'low');
  });

  it('follows the arrow keys on its handle and stops at both ends', async () => {
    phoneSheet();
    const sheet = screen.getByRole('region', { name: 'Beelden van deze plek' });
    screen.getByRole('button', { name: 'Toon meer van de lijst' }).focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(sheet).toHaveAttribute('data-rest', 'low');
    await userEvent.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    expect(sheet).toHaveAttribute('data-rest', 'full');
    await userEvent.keyboard('{ArrowDown}');
    expect(sheet).toHaveAttribute('data-rest', 'half');
  });

  it('shares its rest with the rest of the app', () => {
    phoneSheet();
    act(() => useSheet.getState().setRest('full'));
    expect(screen.getByRole('region', { name: 'Beelden van deze plek' })).toHaveAttribute('data-rest', 'full');
  });

  it('can be steered by its parent instead', async () => {
    const onRestChange = vi.fn();
    phoneSheet({ rest: 'half', onRestChange });
    expect(screen.getByRole('region', { name: 'Beelden van deze plek' })).toHaveAttribute('data-rest', 'half');
    await userEvent.click(screen.getByRole('button', { name: 'Toon meer van de lijst' }));
    expect(onRestChange).toHaveBeenCalledWith('full');
    expect(useSheet.getState().rest).toBe('low');
  });

  it('comes up to half when the keyboard reaches a card in the low sheet', async () => {
    phoneSheet();
    await userEvent.tab(); // the handle
    expect(screen.getByRole('region', { name: 'Beelden van deze plek' })).toHaveAttribute('data-rest', 'low');
    await userEvent.tab(); // the card
    expect(screen.getByRole('link', { name: 'Een kaart' })).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Beelden van deze plek' })).toHaveAttribute('data-rest', 'half');
  });

  // At the low rest most of the list lies below the edge of the map. The card the keyboard
  // lands on (the last one, when walking backwards) must be brought into the part that shows.
  it('brings the card that has the focus into view once it has come up for the keyboard', async () => {
    phoneSheet();
    const card = screen.getByRole('link', { name: 'Een kaart' });
    const scrollIntoView = vi.fn();
    card.scrollIntoView = scrollIntoView;
    await userEvent.tab(); // the handle
    expect(scrollIntoView).not.toHaveBeenCalled();
    await userEvent.tab(); // the card: the sheet comes up
    expect(screen.getByRole('region', { name: 'Beelden van deze plek' })).toHaveAttribute('data-rest', 'half');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('leaves the list where it is when the handle raises the sheet', async () => {
    phoneSheet();
    const scrollIntoView = vi.fn();
    screen.getByRole('link', { name: 'Een kaart' }).scrollIntoView = scrollIntoView;
    await userEvent.click(screen.getByRole('button', { name: 'Toon meer van de lijst' }));
    expect(screen.getByRole('region', { name: 'Beelden van deze plek' })).toHaveAttribute('data-rest', 'half');
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('is not there when closed', () => {
    phoneSheet({ open: false });
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('moves with a finger on its grip and settles on the nearest rest', () => {
    phoneSheet();
    const sheet = screen.getByRole('region', { name: 'Beelden van deze plek' });
    const grip = sheet.querySelector('.sheet-grip') as HTMLElement;
    // A sheet of 600 px in a stage of 668 px, with a grip of 100 px: low shows 156 px.
    Object.defineProperty(sheet, 'offsetHeight', { value: 600 });
    Object.defineProperty(sheet, 'offsetParent', { value: { clientHeight: 668 } });
    Object.defineProperty(grip, 'offsetHeight', { value: 100 });
    // A slow drag: the clock moves on between the samples, so this is no flick.
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      fireEvent.pointerDown(grip, { pointerId: 1, clientX: 100, clientY: 500, button: 0 });
      vi.advanceTimersByTime(300);
      fireEvent.pointerMove(grip, { pointerId: 1, clientX: 102, clientY: 380 });
      expect(sheet).toHaveAttribute('data-dragging', 'true');
      expect(sheet.style.transform).toBe('translateY(324px)'); // 444 at low, moved up 120
      vi.advanceTimersByTime(300);
      fireEvent.pointerMove(grip, { pointerId: 1, clientX: 102, clientY: 340 });
      vi.advanceTimersByTime(300);
      fireEvent.pointerUp(grip, { pointerId: 1, clientX: 102, clientY: 340 });
    } finally {
      vi.useRealTimers();
    }
    expect(sheet).not.toHaveAttribute('data-dragging');
    expect(sheet.style.transform).toBe('');
    expect(sheet).toHaveAttribute('data-rest', 'half'); // 284 is nearest to half (266)
  });

  it('leaves a sideways move on the grip alone', () => {
    phoneSheet();
    const sheet = screen.getByRole('region', { name: 'Beelden van deze plek' });
    const grip = sheet.querySelector('.sheet-grip') as HTMLElement;
    fireEvent.pointerDown(grip, { pointerId: 1, clientX: 100, clientY: 500, button: 0 });
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 160, clientY: 505 });
    fireEvent.pointerUp(grip, { pointerId: 1, clientX: 160, clientY: 505 });
    expect(sheet).not.toHaveAttribute('data-dragging');
    expect(sheet).toHaveAttribute('data-rest', 'low');
  });
});

describe('Sheet on a desktop', () => {
  it('is a panel without a handle or rests', () => {
    render(
      <Sheet label="Beelden van deze plek" mode="desktop" head={<p>60 beelden in de Lindengracht</p>}>
        <p>kaarten</p>
      </Sheet>,
    );
    const panel = screen.getByRole('region', { name: 'Beelden van deze plek' });
    expect(panel).toHaveAttribute('data-mode', 'desktop');
    expect(panel).not.toHaveAttribute('data-rest');
    expect(panel).not.toHaveAttribute('data-map-cover');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('60 beelden in de Lindengracht')).toBeInTheDocument();
    expect(screen.getByText('kaarten')).toBeInTheDocument();
  });
});

describe('restAfterDrag', () => {
  // How far the sheet is moved down at each rest, in pixels.
  const offsets = { full: 0, half: 266, low: 444 };

  it('settles on the nearest rest after a slow drag', () => {
    expect(restAfterDrag({ offsets, at: 20, velocity: 0 })).toBe('full');
    expect(restAfterDrag({ offsets, at: 150, velocity: 0 })).toBe('half');
    expect(restAfterDrag({ offsets, at: 300, velocity: 0.1 })).toBe('half');
    expect(restAfterDrag({ offsets, at: 400, velocity: -0.1 })).toBe('low');
  });

  it('goes one rest further in the direction of a flick', () => {
    expect(restAfterDrag({ offsets, at: 430, velocity: -0.9 })).toBe('half'); // flicked up from low
    expect(restAfterDrag({ offsets, at: 250, velocity: -0.9 })).toBe('full'); // flicked up from half
    expect(restAfterDrag({ offsets, at: 30, velocity: 0.9 })).toBe('half'); // flicked down from full
    expect(restAfterDrag({ offsets, at: 280, velocity: 0.9 })).toBe('low'); // flicked down from half
  });

  it('never leaves the three rests', () => {
    expect(restAfterDrag({ offsets, at: -40, velocity: -2 })).toBe('full');
    expect(restAfterDrag({ offsets, at: 520, velocity: 2 })).toBe('low');
  });
});
