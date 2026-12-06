// apps/web/src/lib/components/workspace/workspace-sidebar.svelte.ts
//
// Which sections of the /projects sidebar are open (Today, Unsorted, Recent chats).
// The icon strip and the panel share one of these, so a click on an icon opens its section.
// Remembered per browser; Today and Unsorted start open, Recent chats starts folded to one line.

export type SidebarSection = 'today' | 'unsorted' | 'chats';

export const SIDEBAR_SECTIONS: readonly SidebarSection[] = ['today', 'unsorted', 'chats'];

// v2: Today joined and Recent activity left (it became Today's "Earlier"), so choices saved
// for the old three sections don't apply.
const KEY = 'projects-sidebar-sections-v2';

export function createSidebarSections() {
	const open = $state<Record<SidebarSection, boolean>>({
		today: true,
		unsorted: true,
		chats: false
	});

	function save() {
		try {
			localStorage.setItem(
				KEY,
				SIDEBAR_SECTIONS.filter((section) => open[section]).join(',')
			);
		} catch {
			// The choice still holds for this visit.
		}
	}

	return {
		isOpen: (section: SidebarSection) => open[section],
		toggle(section: SidebarSection) {
			open[section] = !open[section];
			save();
		},
		/** Open a section and bring it into view inside the sidebar. */
		show(section: SidebarSection) {
			if (!open[section]) {
				open[section] = true;
				save();
			}
			requestAnimationFrame(() =>
				document
					.querySelector(`[data-side-section="${section}"]`)
					?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
			);
		},
		/** Read the saved choice (call from onMount: storage is browser-only). */
		restore() {
			try {
				const saved = localStorage.getItem(KEY);
				if (saved === null) return;
				const picked = new Set(saved.split(','));
				for (const section of SIDEBAR_SECTIONS) open[section] = picked.has(section);
			} catch {
				// Storage can be unavailable (private mode); the defaults stay.
			}
		}
	};
}

export type SidebarSections = ReturnType<typeof createSidebarSections>;
