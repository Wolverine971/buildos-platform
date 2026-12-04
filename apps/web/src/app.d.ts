// apps/web/src/app.d.ts
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedSession } from '$lib/types/verified-session';
import type { Database } from '@buildos/shared-types';
import type { ServerTiming } from '$lib/server/server-timing';

type User = Database['public']['Tables']['users']['Row'];
type Streamable<T> = T | Promise<T>;

declare global {
	// Vite defined constants
	const __DEV__: boolean;
	const __PROD__: boolean;
	const __APP_VERSION__: string;
	const __BUILD_TIME__: string;

	namespace App {
		interface Locals {
			supabase: SupabaseClient<Database>;
			safeGetSession: () => Promise<{
				session: VerifiedSession | null;
				user: User | null;
			}>;
			session: VerifiedSession | null;
			user: User | null;
			/** How this request proved who it is: the web's cookie session or a native
			 *  client's bearer access token. Set by the server hook on every request. */
			authSource?: 'cookie' | 'bearer';
			serverTiming?: ServerTiming;
			_explicitlyCleared?: boolean;
			getCalendarTokens(): Promise<CalendarTokens | null>;
			csrfToken?: string;
			/** The error behind this request's generic 500, kept for the error log. */
			serverErrorCause?: { error: unknown; publicMessage: string };
		}
		interface PageState {
			/** The visible pop-up chat owns this shallow history entry. */
			agentChat?: string;
			/** Closing this chat can pop the entry it pushed. */
			agentChatPushed?: boolean;
			/** Projects desktop: the open project card (shallow history, so Back closes it). */
			desktopCard?: string;
			/** How many card entries the desktop pushed, so Collapse can return past all of them. */
			desktopDepth?: number;
			/** The doc, task or goal open in the card's reader (Back closes it first). */
			desktopPeek?: { kind: 'document' | 'task' | 'goal' | 'plan' | 'milestone'; id: string };
			/** The reader pushed its own entry, so closing it goes Back instead of replacing. */
			desktopPeekPushed?: boolean;
			/** A project card's editor (plan, milestone, risk…) is open: Back closes just it. */
			cardEditor?: boolean;
			/** A project card shows Organize or Consolidate: Back closes just it. */
			cardTool?: boolean;
		}
		interface PageData {
			user: User | null;
			url?: string;
			completedOnboarding?: boolean;
			onboardingProgress?: Streamable<number>;
			stripeEnabled?: boolean;
			/** True when opened inside the BuildOS iPhone app (hides web nav/footer). */
			appMode?: boolean;
			billingContext?: Streamable<{
				subscription: any | null;
				trialStatus: {
					is_in_trial: boolean;
					is_trial_expired: boolean;
					is_in_grace_period: boolean;
					days_until_trial_end: number;
					trial_end_date: string | null;
					has_active_subscription: boolean;
					is_read_only: boolean;
				} | null;
				paymentWarnings: any[];
				isReadOnly: boolean;
				consumptionGate?: {
					billing_state: string;
					billing_tier: string;
					is_frozen: boolean;
					project_count: number;
					lifetime_credits_used: number;
					trigger_reason: string | null;
				} | null;
				loading?: boolean;
			}>;
		}
	}
}

declare module 'svelte' {
	export interface ComponentEvents {
		// Toast events
		dismiss: string;
	}
}

declare module '*.md?raw' {
	const value: string;
	export default value;
}

export interface CalendarTokens {
	access_token: string;
	refresh_token: string;
	expiry_date: number | null;
	scope: string | null;
	updated_at: string | null;
	token_type: string | null;
	hasValidTokens: boolean;
	needsRefresh: boolean;
}

export {};
