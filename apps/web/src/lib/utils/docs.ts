// apps/web/src/lib/utils/docs.ts
import { error } from '@sveltejs/kit';
import type { Component } from 'svelte';
import docsIndex from '../../content/docs/_index.json';

export interface DocSectionMeta {
	slug: string;
	title: string;
	summary: string;
	icon: string;
	order: number;
}

export interface DocPage extends DocSectionMeta {
	lastUpdated?: string;
	readingTime: number;
	seoTitle?: string;
	seoDescription?: string;
	seoKeywords?: string;
}

type DocsIndex = { sections: DocSectionMeta[] };

type DocModule = {
	default: Component;
	metadata?: Record<string, unknown>;
};

const INDEX = docsIndex as DocsIndex;

function isDocModule(module: unknown): module is DocModule & { metadata: Record<string, unknown> } {
	return typeof module === 'object' && module !== null && 'metadata' in module;
}

function estimateReadingTime(module: DocModule): number {
	const metaReading =
		module.metadata && typeof module.metadata.readingTime === 'number'
			? (module.metadata.readingTime as number)
			: null;
	if (metaReading) return metaReading;

	if (module.default && typeof module.default === 'object') {
		try {
			const wordCount = JSON.stringify(module.default).split(/\s+/).length;
			return Math.max(1, Math.ceil(wordCount / 400));
		} catch {
			return 3;
		}
	}
	return 3;
}

function readMetadataString(metadata: Record<string, unknown>, key: string): string | undefined {
	const value = metadata[key];
	return typeof value === 'string' && value.trim() ? value : undefined;
}

function readMetadataKeywords(metadata: Record<string, unknown>): string | undefined {
	const value = metadata.seoKeywords;

	if (typeof value === 'string' && value.trim()) {
		return value;
	}

	if (Array.isArray(value)) {
		const keywords = value.filter(
			(item): item is string => typeof item === 'string' && item.trim().length > 0
		);
		return keywords.length ? keywords.join(', ') : undefined;
	}

	return undefined;
}

export function listDocSections(): DocSectionMeta[] {
	return [...INDEX.sections].sort((a, b) => a.order - b.order);
}

export function getDocSection(slug: string): DocSectionMeta | undefined {
	return INDEX.sections.find((section) => section.slug === slug);
}

// The overview, sidebar and Help use only the index. Import the article on demand
// in the universal page load so the server and browser render the same content.
const articles = import.meta.glob<DocModule>('/src/content/docs/*.md');

export async function loadDocPage(slug: string) {
	const section = getDocSection(slug);
	if (!section) {
		throw error(404, 'Doc section not found');
	}

	const module = await articles[`/src/content/docs/${slug}.md`]?.();

	if (!module || !isDocModule(module)) {
		throw error(404, 'Doc content not found');
	}

	const metadata = module.metadata;
	const lastUpdated =
		typeof metadata?.lastUpdated === 'string' ? (metadata.lastUpdated as string) : undefined;

	const doc: DocPage = {
		...section,
		lastUpdated,
		readingTime: estimateReadingTime(module),
		seoTitle: readMetadataString(metadata, 'seoTitle'),
		seoDescription: readMetadataString(metadata, 'seoDescription'),
		seoKeywords: readMetadataKeywords(metadata)
	};
	return { doc, Content: module.default };
}

export function getSiblingDocs(slug: string): {
	prev: DocSectionMeta | null;
	next: DocSectionMeta | null;
} {
	const sections = listDocSections();
	const index = sections.findIndex((section) => section.slug === slug);
	if (index === -1) return { prev: null, next: null };

	return {
		prev: index > 0 ? (sections[index - 1] ?? null) : null,
		next: index < sections.length - 1 ? (sections[index + 1] ?? null) : null
	};
}
