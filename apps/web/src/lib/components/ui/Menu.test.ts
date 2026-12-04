// apps/web/src/lib/components/ui/Menu.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Harness from './Menu.test-harness.svelte';

afterEach(() => cleanup());

const trigger = () => screen.getByRole('button', { name: 'More options' });
const rows = () =>
	Array.from(screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]'));

async function openByClick() {
	await fireEvent.click(trigger());
	await tick();
	return screen.getByRole('menu', { name: 'Project options' });
}

describe('Menu', () => {
	it('opens from the icon button, wires aria and focuses the first row', async () => {
		render(Harness);
		expect(trigger().getAttribute('aria-haspopup')).toBe('menu');
		expect(trigger().getAttribute('aria-expanded')).toBe('false');
		expect(trigger().getAttribute('title')).toBe('More options');

		const menu = await openByClick();
		expect(trigger().getAttribute('aria-expanded')).toBe('true');
		expect(trigger().getAttribute('aria-controls')).toBe(menu.id);
		// Floats on body so a clipped parent can't cut it.
		expect(menu.parentElement).toBe(document.body);
		expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Icons' }));
	});

	it('marks the chosen option and skips disabled rows with the arrow keys', async () => {
		render(Harness, { props: { view: 'list' } });
		const menu = await openByClick();
		expect(
			screen.getByRole('menuitemradio', { name: 'List' }).getAttribute('aria-checked')
		).toBe('true');
		expect(
			screen.getByRole('menuitemradio', { name: 'Icons' }).getAttribute('aria-checked')
		).toBe('false');

		await fireEvent.keyDown(menu, { key: 'ArrowDown' });
		expect(document.activeElement?.textContent).toContain('List');
		await fireEvent.keyDown(menu, { key: 'ArrowDown' });
		// "Not now" is disabled, so the next stop is Archive.
		expect(document.activeElement?.textContent).toContain('Archive');
		await fireEvent.keyDown(menu, { key: 'ArrowDown' });
		expect(document.activeElement?.textContent).toContain('Icons');
		await fireEvent.keyDown(menu, { key: 'End' });
		expect(document.activeElement?.textContent).toContain('Archive');
		await fireEvent.keyDown(menu, { key: 'Home' });
		expect(document.activeElement?.textContent).toContain('Icons');
	});

	it('runs the pick, closes and hands focus back to the trigger', async () => {
		const onPick = vi.fn();
		render(Harness, { props: { onPick } });
		await openByClick();
		await fireEvent.click(screen.getByRole('menuitem', { name: /Archive/ }));
		await tick();
		await tick();
		expect(onPick).toHaveBeenCalledWith('archive');
		expect(screen.queryByRole('menu')).toBeNull();
		expect(document.activeElement).toBe(trigger());
	});

	it('takes Esc for itself so a card underneath stays open', async () => {
		const outer = vi.fn();
		// A page-level Esc handler (the open card) listens like this.
		document.addEventListener('keydown', outer);
		window.addEventListener('keydown', outer);
		render(Harness);
		const menu = await openByClick();
		await fireEvent.keyDown(menu, { key: 'Escape' });
		await tick();
		expect(screen.queryByRole('menu')).toBeNull();
		expect(document.activeElement).toBe(trigger());
		expect(outer).not.toHaveBeenCalled();
		document.removeEventListener('keydown', outer);
		window.removeEventListener('keydown', outer);
	});

	it('closes on a press outside, a scroll elsewhere, and a second trigger click', async () => {
		render(Harness);
		await openByClick();
		await fireEvent.pointerDown(screen.getByRole('button', { name: 'After' }));
		await tick();
		expect(screen.queryByRole('menu')).toBeNull();

		const menu = await openByClick();
		await fireEvent.scroll(menu);
		await tick();
		expect(screen.queryByRole('menu')).not.toBeNull();
		await fireEvent.scroll(window);
		await tick();
		expect(screen.queryByRole('menu')).toBeNull();

		await openByClick();
		await fireEvent.click(trigger());
		await tick();
		expect(screen.queryByRole('menu')).toBeNull();
	});

	it('opens from the keyboard: ArrowDown to the first row, ArrowUp to the last', async () => {
		render(Harness);
		await fireEvent.keyDown(trigger(), { key: 'ArrowUp' });
		await tick();
		expect(document.activeElement?.textContent).toContain('Archive');
		await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Tab' });
		await tick();
		expect(screen.queryByRole('menu')).toBeNull();
		expect(document.activeElement).toBe(trigger());

		await fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
		await tick();
		expect(rows()[0]).toBe(document.activeElement);
	});

	it('styles a danger row and its hint', async () => {
		render(Harness);
		await openByClick();
		const archive = screen.getByRole('menuitem', { name: /Archive/ });
		expect(archive.dataset.tone).toBe('danger');
		expect(archive.textContent).toContain('Can be undone');
	});
});
