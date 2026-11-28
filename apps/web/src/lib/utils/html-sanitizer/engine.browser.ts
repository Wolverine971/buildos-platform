// apps/web/src/lib/utils/html-sanitizer/engine.browser.ts
//
// Browser engine: DOMPurify on the browser's own HTML parser. It replaces sanitize-html in
// the browser bundle only (see policy.ts for why there are two engines).
//
// How one call works:
//   1. Parse into an inert document (nothing loads, nothing runs).
//   2. Apply the policy's `transformTags` to the parsed tags, which still carry their
//      original attributes (sanitize-html transforms before it filters, too).
//   3. Run DOMPurify over those same nodes. DOMPurify removes every tag outside `allowedTags` and
//      everything executable. A hook applies the policy's finer rules to each attribute:
//      per-tag allowlists, URL schemes, class names. A second hook applies
//      `exclusiveFilter` once a tag's attributes are final.
//   4. DOMPurify serializes the result.
//
// The policy can only remove more than DOMPurify would on its own; it never re-allows
// something DOMPurify blocks.
//
// The returned string never has a raw `<` or `>` inside an attribute value, in any browser
// (see the hook), so every `<` in it starts a real tag. Callers that post-process the string
// depend on that.
import createDOMPurify, { type Config, type DOMPurify } from 'dompurify';
import {
	assertBrowserSafePolicy,
	createNameMatcher,
	isDisallowedUrl,
	URL_ATTRIBUTES,
	type HtmlAttributes,
	type HtmlPolicy
} from './policy';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
/** An attribute name that cannot break out of a tag when written back as HTML. */
const VALID_ATTRIBUTE_NAME = /^[^\0\t\n\f\r /<=>]+$/;

interface CompiledPolicy {
	policy: HtmlPolicy;
	purify: DOMPurify;
	config: Config;
}

const compiledPolicies = new WeakMap<HtmlPolicy, CompiledPolicy>();

function readAttributes(element: Element): HtmlAttributes {
	const attribs: HtmlAttributes = {};
	for (const attribute of Array.from(element.attributes)) {
		attribs[attribute.name] = attribute.value;
	}
	return attribs;
}

function compilePolicy(policy: HtmlPolicy): CompiledPolicy {
	assertBrowserSafePolicy(policy);

	const attributeMatchers = new Map<string, Set<string>>();
	for (const [tag, names] of Object.entries(policy.allowedAttributes)) {
		attributeMatchers.set(tag, new Set(names));
	}
	const classMatchers = new Map<string, (name: string) => boolean>();
	for (const [tag, names] of Object.entries(policy.allowedClasses ?? {})) {
		classMatchers.set(tag, createNameMatcher(names));
	}
	const anyTagAttribute = attributeMatchers.get('*');
	const anyTagClass = classMatchers.get('*');

	// DOMPurify's own allowlist is the union of every attribute a policy names; the hook
	// below narrows it per tag.
	const allAttributes = new Set<string>(Object.values(policy.allowedAttributes).flat());

	// Each policy gets its own DOMPurify instance, because hooks are per instance.
	const purify = createDOMPurify(window);

	purify.addHook('uponSanitizeAttribute', (node, event) => {
		const tag = node.localName;
		const name = event.attrName;
		const allowedHere =
			(attributeMatchers.get(tag)?.has(name) ?? false) ||
			(anyTagAttribute?.has(name) ?? false);
		if (!allowedHere) {
			event.keepAttr = false;
			return;
		}
		// sanitize-html drops an empty value on any attribute that is not boolean; no
		// browser-safe policy allows a boolean attribute, so only `alt=""` may stay empty.
		if (event.attrValue === '' && name !== 'alt') {
			event.keepAttr = false;
			return;
		}
		if (URL_ATTRIBUTES.has(name) && isDisallowedUrl(policy, tag, event.attrValue)) {
			event.keepAttr = false;
			return;
		}
		if (name === 'class') {
			const tagClasses = classMatchers.get(tag);
			// No class rule for this tag (and none for `*`) means any class is fine.
			if (tagClasses || anyTagClass) {
				const kept = event.attrValue
					.split(/\s+/)
					.filter(
						(className) =>
							className !== '' &&
							((tagClasses?.(className) ?? false) ||
								(anyTagClass?.(className) ?? false))
					);
				if (kept.length === 0) {
					event.keepAttr = false;
					return;
				}
				event.attrValue = kept.join(' ');
			}
		}
		// Output guarantee: no attribute value carries a raw `<` or `>`. Browsers older than
		// the 2025 serializer change (Chrome < 138, Firefox < 140, Safari < 26) write those
		// characters unescaped inside attribute values, so `title="<table onmouseover=...>"`
		// would reach callers as literal markup. Callers rewrite this string (the chat and
		// share renderers wrap `<table>` tags with a pattern), which sanitize-html made safe
		// by always escaping them. A URL keeps its meaning percent-encoded; anything else
		// is dropped.
		if (event.attrValue.includes('<') || event.attrValue.includes('>')) {
			if (!URL_ATTRIBUTES.has(name)) {
				event.keepAttr = false;
				return;
			}
			event.attrValue = event.attrValue.replace(/</g, '%3C').replace(/>/g, '%3E');
		}
	});

	const exclusiveFilter = policy.exclusiveFilter;
	if (exclusiveFilter) {
		purify.addHook('afterSanitizeAttributes', (node) => {
			if (node.nodeType !== 1) return;
			const element = node as Element;
			if (exclusiveFilter({ tag: element.localName, attribs: readAttributes(element) })) {
				element.remove();
			}
		});
	}

	const config: Config = {
		ALLOWED_TAGS: [...policy.allowedTags],
		ALLOWED_ATTR: [...allAttributes],
		ALLOW_DATA_ATTR: false,
		ALLOW_ARIA_ATTR: false,
		// sanitize-html keeps the text of a removed tag except for these and <script>/<style>,
		// which DOMPurify already empties.
		ADD_FORBID_CONTENTS: ['textarea', 'option'],
		// Heading anchors come from the heading text ("## Title" -> id="title"). DOMPurify's
		// clobbering guard would strip ids like "title" or "location" and break those
		// anchors. `id` is only ever allowed on h1-h6 here, which cannot shadow `document`
		// properties, and the server engine emits the same ids.
		SANITIZE_DOM: false,
		RETURN_DOM: false,
		RETURN_DOM_FRAGMENT: false,
		WHOLE_DOCUMENT: false
	};

	return { policy, purify, config };
}

/** Rewrite tags per `transformTags` on a parsed, inert tree. */
function applyTransforms(root: HTMLElement, policy: HtmlPolicy): void {
	const transforms = policy.transformTags;
	if (!transforms) return;
	const tags = Object.keys(transforms);
	if (tags.length === 0) return;

	// A static list: replacing an element while walking a live collection skips nodes.
	const candidates = Array.from(root.querySelectorAll(tags.join(',')));
	for (const element of candidates) {
		// Same-named tags inside <svg>/<math> are not HTML; DOMPurify removes those whole.
		if (element.namespaceURI !== HTML_NAMESPACE) continue;
		const transform = transforms[element.localName];
		if (!transform) continue;

		const before = readAttributes(element);
		const result = transform(element.localName, { ...before });
		const renamed = result.tagName !== element.localName;
		const target = renamed ? root.ownerDocument.createElement(result.tagName) : element;

		// Only touch what the transform changed. Attributes it left alone stay as the parser
		// made them (DOMPurify judges them next), which matters for names such as `"x` that
		// the parser accepts and setAttribute refuses.
		if (!renamed) {
			for (const name of Object.keys(before)) {
				if (!Object.prototype.hasOwnProperty.call(result.attribs, name)) {
					target.removeAttribute(name);
				}
			}
		}
		for (const [name, value] of Object.entries(result.attribs)) {
			if (typeof value !== 'string' || !VALID_ATTRIBUTE_NAME.test(name)) continue;
			if (!renamed && before[name] === value) continue;
			try {
				target.setAttribute(name, value);
			} catch {
				// A name the DOM will not set cannot reach the output either; skip it.
			}
		}

		if (target !== element) {
			while (element.firstChild) target.appendChild(element.firstChild);
			element.replaceWith(target);
		}
	}
}

export function sanitizeWithPolicy(html: string, policy: HtmlPolicy): string {
	let compiled = compiledPolicies.get(policy);
	if (!compiled) {
		compiled = compilePolicy(policy);
		compiledPolicies.set(policy, compiled);
	}

	// An inert document: its images do not load and its scripts never run.
	const parsed = new DOMParser().parseFromString(html, 'text/html');
	applyTransforms(parsed.body, policy);

	// Hand DOMPurify the transformed nodes themselves (not a re-serialized string), so the
	// tags it judges are exactly the ones the transforms saw. It takes a fragment; given the
	// <body> element it would try to remove that as a disallowed tag.
	const fragment = parsed.createDocumentFragment();
	while (parsed.body.firstChild) fragment.appendChild(parsed.body.firstChild);

	return compiled.purify.sanitize(fragment, compiled.config) as string;
}
