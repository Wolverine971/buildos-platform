// apps/web/src/lib/components/tables/TableImportSource.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import TableImportSource from './TableImportSource.svelte';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it('shows readers the recorded import date and original sheet tab', () => {
	const url = 'https://docs.google.com/spreadsheets/d/example/edit#gid=12';
	render(TableImportSource, {
		source: { kind: 'csv', url, created_at: '2026-12-02T17:00:00Z' },
		revision: 8,
		readonly: true,
		onSave: vi.fn()
	});
	expect(screen.getByText('Imported Dec 2, 2026')).toHaveAttribute(
		'datetime',
		'2026-12-02T17:00:00Z'
	);
	expect(screen.getByRole('link', { name: 'Open source' })).toHaveAttribute('href', url);
	expect(screen.queryByRole('button')).toBeNull();
});

it('lets an editor attach a source to an existing import', async () => {
	// jsdom has no layout observer for the anchored editor.
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
		}
	);
	const onSave = vi.fn().mockResolvedValue(true);
	render(TableImportSource, {
		source: { kind: 'paste' },
		revision: 7,
		readonly: false,
		onSave
	});
	expect(screen.getByText('Imported')).toBeInTheDocument();
	await fireEvent.click(screen.getByRole('button', { name: 'Add source link' }));
	await fireEvent.input(screen.getByRole('textbox', { name: 'Source link' }), {
		target: { value: 'example.org/sheet' }
	});
	await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
	expect(onSave).toHaveBeenCalledWith('https://example.org/sheet', 7);
});
