<!-- apps/web/src/routes/design-system/zz-home-team/+page.svelte -->
<!-- TEMPORARY: side-by-side of the homepage "and so can your friends" variants, for DJ to pick.
     Delete this route once one is chosen. -->
<script lang="ts">
	import HomeTeamStepper from '$lib/components/landing/HomeTeamStepper.svelte';
	import HomeTeamScroll from '$lib/components/landing/HomeTeamScroll.svelte';
	import HomeTeamTalk from '$lib/components/landing/HomeTeamTalk.svelte';
</script>

<svelte:head><meta name="robots" content="noindex" /></svelte:head>

<div class="bg-background text-foreground">
	<section id="a" class="border-b border-border">
		<p class="mx-auto max-w-5xl px-3 pt-6 font-mono text-xs text-muted-foreground sm:px-6">
			A · 1-2-3 stepper
		</p>
		<div class="mx-auto max-w-5xl px-3 py-12 sm:px-6 sm:py-16"><HomeTeamStepper /></div>
	</section>
	<section id="b" class="border-b border-border">
		<p class="mx-auto max-w-5xl px-3 pt-6 font-mono text-xs text-muted-foreground sm:px-6">
			B · scroll build-up
		</p>
		<div class="mx-auto max-w-5xl px-3 py-12 sm:px-6 sm:py-16"><HomeTeamScroll /></div>
	</section>
	<section id="c">
		<p class="mx-auto max-w-5xl px-3 pt-6 font-mono text-xs text-muted-foreground sm:px-6">
			C · the conversation
		</p>
		<div class="mx-auto max-w-5xl px-3 py-12 sm:px-6 sm:py-16"><HomeTeamTalk /></div>
	</section>
</div>
