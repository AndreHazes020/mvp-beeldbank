import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Badge } from '../../src/components/Badge.tsx';
import { Banner } from '../../src/components/Banner.tsx';
import { Button } from '../../src/components/Button.tsx';
import { Card } from '../../src/components/Card.tsx';
import { Chip } from '../../src/components/Chip.tsx';
import { Icon, ICON_NAMES } from '../../src/components/Icon.tsx';
import { IconButton } from '../../src/components/IconButton.tsx';
import { Notice } from '../../src/components/Notice.tsx';
import { Skeleton } from '../../src/components/Skeleton.tsx';
import { useApp } from '../../src/store/store.ts';

beforeEach(() => {
  act(() => useApp.setState({ lang: 'nl' }));
});

describe('Icon', () => {
  it('is hidden from screen readers when it has no label', () => {
    const { container } = render(<Icon name="search" />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).not.toHaveAttribute('role');
  });

  it('is a named picture when it has a label', () => {
    render(<Icon name="frame" label="Als print te bestellen" />);
    expect(screen.getByRole('img', { name: 'Als print te bestellen' })).toBeInTheDocument();
  });

  it('draws every icon in the list', () => {
    expect(ICON_NAMES.length).toBeGreaterThan(15);
    for (const name of ICON_NAMES) {
      const { container, unmount } = render(<Icon name={name} />);
      expect(container.querySelector('svg')?.childElementCount, name).toBeGreaterThan(0);
      unmount();
    }
  });
});

describe('Button', () => {
  it('is a button that does not submit a form by itself', () => {
    render(<Button>Probeer opnieuw</Button>);
    const button = screen.getByRole('button', { name: 'Probeer opnieuw' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('data-variant', 'secondary');
  });

  it('takes the look it is asked for', () => {
    render(
      <Button variant="primary" size="lg">
        Lijst deze foto in
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Lijst deze foto in' });
    expect(button).toHaveAttribute('data-variant', 'primary');
    expect(button).toHaveAttribute('data-size', 'lg');
  });

  it('is a link when it has an address', () => {
    render(<Button href="/nl/?i=abc">Bekijk dit beeld</Button>);
    expect(screen.getByRole('link', { name: 'Bekijk dit beeld' })).toHaveAttribute('href', '/nl/?i=abc');
  });

  it('calls its handler, and not while it is busy or switched off', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Deel</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Deel' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(
      <Button onClick={onClick} busy>
        Deel
      </Button>,
    );
    const busy = screen.getByRole('button', { name: 'Deel' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(busy);
    rerender(
      <Button onClick={onClick} disabled>
        Deel
      </Button>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Deel' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('keeps an icon out of its name', () => {
    render(<Button icon="share">Deel</Button>);
    expect(screen.getByRole('button', { name: 'Deel' }).querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('IconButton', () => {
  it('has the label as its name and as its tooltip', () => {
    render(<IconButton icon="close" label="Sluiten" />);
    const button = screen.getByRole('button', { name: 'Sluiten' });
    expect(button).toHaveAttribute('title', 'Sluiten');
    expect(button).toHaveAttribute('type', 'button');
    expect(button).not.toHaveAttribute('aria-pressed');
  });

  it('says whether it is pressed when it is a switch', () => {
    render(<IconButton icon="locate" label="Gebruik mijn locatie" pressed />);
    expect(screen.getByRole('button', { name: 'Gebruik mijn locatie' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Badge', () => {
  it('says in the language of the visitor that an image can be ordered', () => {
    const { rerender } = render(<Badge kind="sale" />);
    expect(screen.getByText('Als print te bestellen')).toBeInTheDocument();
    act(() => useApp.setState({ lang: 'en' }));
    rerender(<Badge kind="sale" />);
    expect(screen.getByText('Available as a print')).toBeInTheDocument();
  });

  it('shows its own words when given', () => {
    render(<Badge>verdwenen straat</Badge>);
    expect(screen.getByText('verdwenen straat')).toHaveAttribute('data-kind', 'quiet');
  });
});

describe('Banner', () => {
  it('carries the prototype line in both languages', () => {
    const { rerender } = render(<Banner />);
    expect(screen.getByRole('note')).toHaveTextContent('Prototype, alleen testbestellingen, niet verbonden aan het Stadsarchief Amsterdam');
    act(() => useApp.setState({ lang: 'en' }));
    rerender(<Banner />);
    expect(screen.getByRole('note')).toHaveTextContent('Prototype, test orders only, not affiliated with the Stadsarchief Amsterdam');
  });
});

describe('Chip', () => {
  it('is a switch that reports the new position', async () => {
    const onPressedChange = vi.fn();
    const { rerender } = render(
      <Chip pressed={false} onPressedChange={onPressedChange}>
        Alleen foto's
      </Chip>,
    );
    const chip = screen.getByRole('button', { name: "Alleen foto's" });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(chip);
    expect(onPressedChange).toHaveBeenLastCalledWith(true);
    rerender(
      <Chip pressed onPressedChange={onPressedChange}>
        Alleen foto's
      </Chip>,
    );
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(chip);
    expect(onPressedChange).toHaveBeenLastCalledWith(false);
  });

  it('is a plain button when it is not a switch', async () => {
    const onClick = vi.fn();
    render(<Chip onClick={onClick}>rond 1900</Chip>);
    const chip = screen.getByRole('button', { name: 'rond 1900' });
    expect(chip).not.toHaveAttribute('aria-pressed');
    await userEvent.click(chip);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('can be marked as the one chosen of a row', () => {
    render(<Chip selected>rond 1900</Chip>);
    expect(screen.getByRole('button', { name: 'rond 1900' })).toHaveAttribute('aria-current', 'true');
  });
});

describe('Skeleton', () => {
  it('is nothing to a screen reader', () => {
    const { container } = render(<Skeleton shape="card" />);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(container.firstElementChild).toHaveAttribute('data-shape', 'card');
  });
});

describe('Notice', () => {
  it('says its one line politely', () => {
    render(<Notice>De oude kaarten laden nu niet.</Notice>);
    expect(screen.getByRole('status')).toHaveTextContent('De oude kaarten laden nu niet.');
  });

  it('offers to try again when there is a way to', async () => {
    const onRetry = vi.fn();
    render(<Notice onRetry={onRetry}>De beelden van deze plek laden nu niet.</Notice>);
    await userEvent.click(screen.getByRole('button', { name: 'Probeer opnieuw' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('has no button without a way to try again', () => {
    render(<Notice>De kaart laadt nu niet.</Notice>);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Card', () => {
  const olie = { title: 'Lindengracht 93, gezien naar de Brouwersgracht', picture: 'https://pictures.invalid/olie.jpg', meta: 'Jacob Olie, 1894' };

  it('is a plain card unless the image is for sale', () => {
    const { container } = render(<Card {...olie} />);
    expect(container.firstElementChild).toHaveAttribute('data-for-sale', 'false');
    expect(screen.queryByText('Als print te bestellen')).not.toBeInTheDocument();
  });

  it('wears the mat, the frame and the badge when the image is for sale', () => {
    const { container } = render(<Card {...olie} forSale />);
    expect(container.firstElementChild).toHaveAttribute('data-for-sale', 'true');
    expect(screen.getByText('Als print te bestellen')).toBeInTheDocument();
  });

  it('shows the picture lazily with the title as its text, and the title in Dutch', () => {
    render(<Card {...olie} ratio={1.5} />);
    const img = screen.getByRole('img', { name: olie.title });
    expect(img).toHaveAttribute('src', olie.picture);
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(screen.getByText(olie.title, { selector: '.card-title' })).toHaveAttribute('lang', 'nl');
    expect(screen.getByText('Jacob Olie, 1894')).toBeInTheDocument();
  });

  it('shows a quiet stand-in when the picture fails', () => {
    render(<Card {...olie} />);
    fireEvent.error(screen.getByRole('img', { name: olie.title }));
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('Dit beeld laadt nu niet')).toBeInTheDocument();
  });

  it('tries a new picture address again after a failure', () => {
    const { rerender } = render(<Card {...olie} />);
    fireEvent.error(screen.getByRole('img', { name: olie.title }));
    rerender(<Card {...olie} picture="https://pictures.invalid/olie-2.jpg" />);
    expect(screen.getByRole('img', { name: olie.title })).toHaveAttribute('src', 'https://pictures.invalid/olie-2.jpg');
  });

  it('has no picture element without a picture', () => {
    render(<Card title={olie.title} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('is one link with its own address, and opens in place', async () => {
    const onOpen = vi.fn((e: { preventDefault(): void }) => e.preventDefault());
    render(<Card {...olie} href="/nl/?i=abc" onOpen={onOpen} where="op dit adres, 40 m" />);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', '/nl/?i=abc');
    expect(link).toHaveTextContent('op dit adres, 40 m');
    await userEvent.click(link);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('is a button when it has no address of its own', async () => {
    const onOpen = vi.fn();
    render(<Card {...olie} onOpen={onOpen} />);
    await userEvent.click(screen.getByRole('button'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('can be marked as the card the map points at', () => {
    const { container } = render(<Card {...olie} active />);
    expect(container.firstElementChild).toHaveAttribute('data-active', 'true');
  });
});
