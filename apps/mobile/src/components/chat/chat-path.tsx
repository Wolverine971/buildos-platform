// apps/mobile/src/components/chat/chat-path.tsx
// Where this chat is, as a path under the nav bar, like the website's chat header
// (AgentChatPath.svelte): the project's own tile leads it, then Everything › Folder › Project
// › the one thing in it. Tap an earlier step to zoom out to it; the step you are on opens
// what is inside it. The key in front goes up exactly one step.
import type { DesktopProject } from '@buildos/api-client';
import { type ComponentRef, useRef } from 'react';
import {
	type GestureResponderEvent,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View
} from 'react-native';

import { BoltMark, ChevronDown, ChevronLeft, playHaptic, ProjectTile } from '@/components/kit';
import type { ZoomOrigin } from '@/hooks/use-zoom';
import type { PathStep } from '@/lib/chat/zoom';
import { useInk } from '@/providers/theme-provider';
import { typeScale, withAlpha } from '@/theme';

/** Where the tap landed, for the zoom to grow out of. */
export const tapPoint = (event: GestureResponderEvent): ZoomOrigin => ({
	x: event.nativeEvent.pageX,
	y: event.nativeEvent.pageY
});

export function ChatPath({
	steps,
	lead,
	canGoUp,
	disabled,
	onUp,
	onStep
}: {
	steps: PathStep[];
	/** The project's tile, or null for Everything (the bolt). */
	lead: DesktopProject | null;
	canGoUp: boolean;
	/** While a reply is coming in: the path reads, but nothing moves. */
	disabled?: boolean;
	onUp: (origin: ZoomOrigin) => void;
	onStep: (step: PathStep, origin: ZoomOrigin) => void;
}) {
	const { colors } = useInk();
	const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
	const spoken = steps.map((step) => step.label).join(', then ');

	return (
		<View
			style={[styles.bar, { borderBottomColor: withAlpha(colors.border, 0.7) }]}
			accessibilityLabel={`Chatting about ${spoken}`}
		>
			{canGoUp ? (
				<Pressable
					accessibilityRole="button"
					accessibilityLabel="Up one step"
					disabled={disabled}
					hitSlop={8}
					onPress={(event) => {
						playHaptic('selection');
						onUp(tapPoint(event));
					}}
					style={({ pressed }) => [
						styles.up,
						{ borderColor: colors.border, backgroundColor: colors.card },
						pressed && { backgroundColor: colors.muted }
					]}
				>
					<ChevronLeft size={16} color={colors.mutedForeground} strokeWidth={2.2} />
				</Pressable>
			) : null}
			{lead ? (
				<ProjectTile project={lead} size={26} />
			) : (
				<View
					style={[styles.leadIcon, { backgroundColor: withAlpha(colors.accent, 0.15) }]}
				>
					<BoltMark size={13} />
				</View>
			)}
			<ScrollView
				ref={scroller}
				horizontal
				showsHorizontalScrollIndicator={false}
				onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}
				contentContainerStyle={styles.steps}
				style={styles.scroll}
			>
				{steps.map((step, index) => (
					<View key={step.key} style={styles.stepWrap}>
						{index > 0 ? (
							<Text style={[styles.sep, { color: colors.mutedForeground }]}>›</Text>
						) : null}
						<Pressable
							accessibilityRole={step.action ? 'button' : 'text'}
							accessibilityState={{ selected: step.here, disabled }}
							accessibilityHint={
								step.action?.do === 'inside'
									? 'Pick one thing in this project'
									: step.action?.do === 'widen'
										? 'Widens this chat to the whole project'
										: step.action
											? 'Zooms out to here'
											: undefined
							}
							disabled={!step.action || disabled}
							onPress={(event) => {
								if (!step.action) return;
								playHaptic('selection');
								onStep(step, tapPoint(event));
							}}
							style={({ pressed }) => [
								styles.step,
								pressed && { backgroundColor: colors.muted }
							]}
						>
							<Text
								numberOfLines={1}
								maxFontSizeMultiplier={1.3}
								style={[
									typeScale.row,
									styles.label,
									{
										color: step.here
											? colors.foreground
											: colors.mutedForeground,
										fontWeight: step.here ? '600' : '500'
									}
								]}
							>
								{step.label}
							</Text>
							{step.here && step.action ? (
								<ChevronDown size={13} color={colors.mutedForeground} />
							) : null}
						</Pressable>
					</View>
				))}
			</ScrollView>
		</View>
	);
}

const styles = StyleSheet.create({
	bar: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 8,
		paddingLeft: 12,
		paddingRight: 6,
		paddingVertical: 6,
		borderBottomWidth: 1
	},
	up: {
		width: 30,
		height: 30,
		borderRadius: 8,
		borderWidth: 1,
		alignItems: 'center',
		justifyContent: 'center'
	},
	leadIcon: {
		width: 26,
		height: 26,
		borderRadius: 7,
		alignItems: 'center',
		justifyContent: 'center'
	},
	scroll: { flex: 1 },
	steps: { alignItems: 'center', paddingRight: 8 },
	stepWrap: { flexDirection: 'row', alignItems: 'center' },
	sep: { paddingHorizontal: 1, fontSize: 13 },
	step: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 2,
		minHeight: 34,
		paddingHorizontal: 6,
		borderRadius: 7
	},
	label: { maxWidth: 220 }
});
