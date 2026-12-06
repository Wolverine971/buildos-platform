<!-- apps/web/src/lib/components/landing/HomeSwoopArrow.svelte -->
<!-- The hand-drawn arrow at the bottom of the hero: "That's you on your own. There's more," then
     a swoop down into the next section (friends, agents, their agents). It draws itself the
     first time it comes on screen. Reduced motion shows it drawn. -->
<script lang="ts">
	import type { Attachment } from 'svelte/attachments';

	// Drawn as-is on the server and without motion; armed (blank) once the page can draw it.
	let armed = $state(false);
	let drawn = $state(false);

	const drawOnView: Attachment<HTMLElement> = (node) => {
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		armed = true;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				drawn = true;
				observer.disconnect();
			},
			{ threshold: 0.6 }
		);
		observer.observe(node);
		return () => observer.disconnect();
	};
</script>

<div class="swoop" class:armed class:drawn {@attach drawOnView}>
	<p class="note">
		That's you on your own.
		<span class="more">There's more.</span>
	</p>
	<svg class="arrow" viewBox="0 0 140 170" aria-hidden="true">
		<path
			class="line"
			pathLength="1"
			d="M18 10 C 88 2, 132 40, 112 82 C 96 116, 52 112, 58 140 C 61 152, 66 158, 70 164"
		/>
		<path class="head" pathLength="1" d="M56 152 L 70 165 L 80 148" />
	</svg>
</div>

<style>
	.swoop {
		position: relative;
		display: flex;
		align-items: flex-start;
		justify-content: center;
		gap: 0.25rem;
		/* The arrow hangs over the section line into the next section. */
		margin-bottom: -7rem;
		pointer-events: none;
		z-index: 1;
	}

	.note {
		margin-top: 0.35rem;
		font-size: 1.05rem;
		font-weight: 600;
		text-align: right;
		line-height: 1.35;
		color: hsl(var(--foreground));
	}
	.more {
		display: block;
		color: hsl(var(--accent));
	}

	.arrow {
		width: 7.5rem;
		height: 9.1rem;
		flex: none;
		overflow: visible;
	}
	.line,
	.head {
		fill: none;
		stroke: hsl(var(--accent));
		stroke-width: 3.2;
		stroke-linecap: round;
		stroke-linejoin: round;
		stroke-dasharray: 1;
		stroke-dashoffset: 0;
	}
	.armed .line,
	.armed .head {
		stroke-dashoffset: 1;
	}
	.armed.drawn .line {
		animation: swoop-draw 1100ms cubic-bezier(0.55, 0.1, 0.3, 1) 150ms forwards;
	}
	.armed.drawn .head {
		animation: swoop-draw 280ms ease-out 1200ms forwards;
	}
	@keyframes swoop-draw {
		to {
			stroke-dashoffset: 0;
		}
	}

	.armed .note {
		opacity: 0;
		transform: translateY(6px);
		transition:
			opacity 500ms ease-out,
			transform 500ms ease-out;
	}
	.armed.drawn .note {
		opacity: 1;
		transform: none;
	}
</style>
