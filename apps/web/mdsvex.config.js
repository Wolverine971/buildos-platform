// apps/web/mdsvex.config.js
import { fileURLToPath } from 'node:url';
import { defineMDSveXConfig as defineConfig } from 'mdsvex';
import rehypeSlug from 'rehype-slug';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import remarkGfm from 'remark-gfm';
import remarkToc from 'remark-toc';

const blogLayoutPath = fileURLToPath(
	new URL('./src/lib/components/blogs/BlogLayout.svelte', import.meta.url)
);
const docsLayoutPath = fileURLToPath(
	new URL('./src/lib/components/docs/DocsContentLayout.svelte', import.meta.url)
);

// Count rendered guide text at compile time. Svelte components don't expose their
// word count at runtime, and shipping a raw Markdown copy would double the content.
function docsReadingTime() {
	return (tree, file) => {
		const metadata = file.data.fm;
		if (metadata?.layout !== 'docs' || metadata.readingTime) return;
		let words = 0;
		function count(node) {
			if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') {
				words += node.value.match(/\S+/g)?.length ?? 0;
			}
			node.children?.forEach(count);
		}
		count(tree);
		metadata.readingTime = Math.max(1, Math.ceil(words / 200));
	};
}

const config = defineConfig({
	extensions: ['.svelte.md', '.md', '.svx'],
	smartypants: {
		dashes: 'oldschool'
	},
	remarkPlugins: [remarkGfm, docsReadingTime, [remarkToc, { tight: true, maxDepth: 3 }]],
	rehypePlugins: [
		rehypeSlug,
		[
			rehypeAutolinkHeadings,
			{
				behavior: 'wrap',
				properties: {
					className: ['heading-link']
				}
			}
		]
	],
	layout: {
		docs: docsLayoutPath,
		_: blogLayoutPath
	}
});

export default config;
