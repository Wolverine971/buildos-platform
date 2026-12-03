// apps/mobile/src/components/chat/focus-sheet.tsx
// What in one project a chat is about: the whole project, or one task, doc, goal, plan,
// milestone or risk, as the website's ProjectChatPicker. The same picker is the "what in it"
// screen right after a project's tile is tapped (ProjectPicker), and the sheet that changes
// it mid-chat (FocusSheet: same session, the next message carries the new focus).
import type { DesktopProject } from '@buildos/api-client';
import { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
	BoltSpinner,
	Check,
	ChevronRight,
	Folder,
	MicroLabel,
	NavKey,
	playHaptic,
	ProjectTile,
	Search,
	X
} from '@/components/kit';
import { useProject } from '@/hooks/use-entities';
import type { ZoomOrigin } from '@/hooks/use-zoom';
import type { ChatFocus } from '@/lib/chat/context';
import { focusSections } from '@/lib/chat/opening';
import { useInk } from '@/providers/theme-provider';
import { radius, spacing, typeScale, withAlpha } from '@/theme';

import { tapPoint } from './chat-path';

export function ProjectPicker({
	projectId,
	projectName,
	tile,
	current,
	wholeActive = false,
	onSelect
}: {
	projectId: string;
	projectName: string;
	/** The project's Workspace tile, so this reads as the tile you just tapped. */
	tile: DesktopProject | null;
	current: ChatFocus | undefined;
	/** Mid-chat: the chat is about the whole project now. */
	wholeActive?: boolean;
	/** null = the whole project. */
	onSelect: (focus: ChatFocus | null, origin: ZoomOrigin) => void;
}) {
	const ink = useInk();
	const { colors } = ink;
	const project = useProject(projectId);
	const [query, setQuery] = useState('');
	const sections = useMemo(() => focusSections(project.data, query), [project.data, query]);
	const rowStyle = (pressed: boolean) => [
		styles.row,
		{ borderBottomColor: withAlpha(colors.border, 0.7) },
		pressed && { backgroundColor: colors.muted }
	];

	return (
		<ScrollView
			style={styles.fill}
			keyboardShouldPersistTaps="handled"
			keyboardDismissMode="on-drag"
			contentContainerStyle={styles.listContent}
		>
			<View style={styles.lead}>
				{tile ? (
					<ProjectTile project={tile} size={48} />
				) : (
					<View
						style={[
							styles.leadIcon,
							{ backgroundColor: withAlpha(colors.accent, 0.12) }
						]}
					>
						<Folder size={20} color={colors.accent} strokeWidth={2} />
					</View>
				)}
				<View style={styles.leadText}>
					<Text
						numberOfLines={1}
						maxFontSizeMultiplier={1.4}
						style={[typeScale.title, { color: colors.foreground }]}
					>
						{projectName}
					</Text>
					<Text
						maxFontSizeMultiplier={1.4}
						style={[typeScale.meta, { color: colors.mutedForeground }]}
					>
						Talk about the whole project, or pick one thing in it.
					</Text>
				</View>
			</View>

			<Pressable
				accessibilityRole="button"
				accessibilityState={{ selected: wholeActive }}
				accessibilityLabel="The whole project"
				accessibilityHint="Tasks, docs, goals, everything in it"
				onPress={(event) => {
					playHaptic('selection');
					onSelect(null, tapPoint(event));
				}}
				style={({ pressed }) => [
					styles.whole,
					{
						borderColor: wholeActive ? colors.accent : withAlpha(colors.accent, 0.5),
						backgroundColor:
							pressed || wholeActive ? withAlpha(colors.accent, 0.08) : colors.card,
						boxShadow: ink.shadows.ink
					}
				]}
			>
				<View style={styles.rowText}>
					<Text
						maxFontSizeMultiplier={1.4}
						style={[typeScale.section, { color: colors.foreground }]}
					>
						The whole project
					</Text>
					<Text
						maxFontSizeMultiplier={1.4}
						style={[typeScale.small, { color: colors.mutedForeground }]}
					>
						Tasks, docs, goals, everything in it.
					</Text>
				</View>
				{wholeActive ? (
					<Check size={16} color={colors.accent} strokeWidth={2.4} />
				) : (
					<View style={[styles.pill, { backgroundColor: colors.accent }]}>
						<Text
							maxFontSizeMultiplier={1.2}
							style={[
								typeScale.small,
								styles.pillText,
								{ color: colors.accentForeground }
							]}
						>
							Chat
						</Text>
						<ChevronRight size={13} color={colors.accentForeground} strokeWidth={2.4} />
					</View>
				)}
			</Pressable>

			<MicroLabel style={styles.sectionTitle}>Or one thing in it</MicroLabel>
			<View style={styles.searchWrap}>
				<View
					style={[
						styles.search,
						{
							backgroundColor: colors.card,
							borderColor: colors.border,
							boxShadow: ink.shadows.ink
						}
					]}
				>
					<Search size={16} color={colors.mutedForeground} strokeWidth={2} />
					<TextInput
						value={query}
						onChangeText={setQuery}
						placeholder="Find tasks, docs, goals"
						placeholderTextColor={colors.mutedForeground}
						accessibilityLabel="Search this project"
						autoCorrect={false}
						returnKeyType="search"
						clearButtonMode="while-editing"
						maxFontSizeMultiplier={1.4}
						style={[typeScale.row, styles.searchInput, { color: colors.foreground }]}
					/>
				</View>
			</View>
			{project.isPending ? (
				<View style={styles.center}>
					<BoltSpinner size={24} label="Loading this project" />
				</View>
			) : project.isError ? (
				<View style={styles.center}>
					<Text
						maxFontSizeMultiplier={1.4}
						style={[typeScale.row, { color: colors.destructive }]}
					>
						Couldn't load this project.
					</Text>
				</View>
			) : sections.length === 0 ? (
				<View style={styles.center}>
					<Text
						maxFontSizeMultiplier={1.4}
						style={[typeScale.row, { color: colors.mutedForeground }]}
					>
						{query.trim() ? 'Nothing matches.' : 'Nothing in it yet.'}
					</Text>
				</View>
			) : (
				sections.map((section) => (
					<View key={section.kind}>
						<MicroLabel style={styles.sectionHead}>{section.label}</MicroLabel>
						{section.items.map((item) => {
							const selected = current?.kind === item.kind && current.id === item.id;
							return (
								<Pressable
									key={`${item.kind}:${item.id}`}
									accessibilityRole="button"
									accessibilityState={{ selected }}
									accessibilityLabel={`${section.label.slice(0, -1)} ${item.name}`}
									onPress={(event) => {
										playHaptic('selection');
										onSelect(
											{ kind: item.kind, id: item.id, name: item.name },
											tapPoint(event)
										);
									}}
									style={({ pressed }) => rowStyle(pressed)}
								>
									<View style={styles.rowText}>
										<Text
											numberOfLines={2}
											maxFontSizeMultiplier={1.4}
											style={[typeScale.row, { color: colors.foreground }]}
										>
											{item.name.trim() || 'Untitled'}
										</Text>
										{item.meta ? (
											<Text
												maxFontSizeMultiplier={1.4}
												style={[
													typeScale.small,
													{ color: colors.mutedForeground }
												]}
											>
												{item.meta}
											</Text>
										) : null}
									</View>
									{selected ? (
										<Check size={16} color={colors.accent} strokeWidth={2.4} />
									) : (
										<ChevronRight size={15} color={colors.mutedForeground} />
									)}
								</Pressable>
							);
						})}
					</View>
				))
			)}
		</ScrollView>
	);
}

/** The same picker over an open chat: change what it is about without leaving it. */
export function FocusSheet({
	visible,
	projectId,
	projectName,
	tile,
	current,
	onSelect,
	onSomethingElse,
	onClose
}: {
	visible: boolean;
	projectId: string;
	projectName: string;
	tile: DesktopProject | null;
	current: ChatFocus | undefined;
	/** null = the whole project. */
	onSelect: (focus: ChatFocus | null) => void;
	/** Leave this chat for a new one about something else (the opening screen). */
	onSomethingElse: () => void;
	onClose: () => void;
}) {
	const { colors } = useInk();
	const insets = useSafeAreaInsets();

	return (
		<Modal
			visible={visible}
			animationType="slide"
			presentationStyle="pageSheet"
			onRequestClose={onClose}
		>
			<View style={[styles.sheet, { backgroundColor: colors.background }]}>
				<View style={[styles.head, { borderBottomColor: withAlpha(colors.border, 0.7) }]}>
					<Text
						maxFontSizeMultiplier={1.4}
						style={[typeScale.sheetTitle, { color: colors.foreground }]}
					>
						What in it
					</Text>
					<NavKey
						icon={X}
						accessibilityLabel="Close"
						haptic="selection"
						onPress={onClose}
					/>
				</View>
				{visible ? (
					<ProjectPicker
						projectId={projectId}
						projectName={projectName}
						tile={tile}
						current={current}
						wholeActive={!current}
						onSelect={(focus) => onSelect(focus)}
					/>
				) : null}
				<View
					style={[
						styles.footer,
						{
							borderTopColor: withAlpha(colors.border, 0.7),
							paddingBottom: insets.bottom + spacing.md
						}
					]}
				>
					<Pressable
						accessibilityRole="button"
						accessibilityLabel="Chat about something else"
						accessibilityHint="Starts a new chat and asks what it is about"
						onPress={() => {
							playHaptic('selection');
							onSomethingElse();
						}}
						style={({ pressed }) => [styles.elsewhere, pressed && { opacity: 0.6 }]}
					>
						<Text
							maxFontSizeMultiplier={1.4}
							style={[typeScale.row, { color: colors.accent }]}
						>
							Chat about something else
						</Text>
						<Text
							maxFontSizeMultiplier={1.4}
							style={[typeScale.small, { color: colors.mutedForeground }]}
						>
							Starts a new chat. This one stays under Earlier chats.
						</Text>
					</Pressable>
				</View>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	fill: { flex: 1 },
	sheet: { flex: 1 },
	head: {
		flexDirection: 'row',
		alignItems: 'center',
		justifyContent: 'space-between',
		paddingLeft: 18,
		paddingRight: 12,
		paddingTop: 14,
		paddingBottom: 12,
		borderBottomWidth: 1
	},
	lead: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 12,
		paddingHorizontal: 16,
		paddingTop: 16
	},
	leadIcon: {
		width: 48,
		height: 48,
		borderRadius: 11,
		alignItems: 'center',
		justifyContent: 'center'
	},
	leadText: { flex: 1, gap: 2 },
	whole: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 10,
		marginHorizontal: 14,
		marginTop: 14,
		paddingHorizontal: 14,
		paddingVertical: 13,
		borderRadius: radius.md,
		borderWidth: 1
	},
	pill: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 2,
		paddingLeft: 11,
		paddingRight: 8,
		paddingVertical: 5,
		borderRadius: 999
	},
	pillText: { fontWeight: '600' },
	sectionTitle: { paddingHorizontal: 18, paddingTop: 20, paddingBottom: 2 },
	searchWrap: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 4 },
	search: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 8,
		paddingHorizontal: 12,
		height: 44,
		borderRadius: radius.md,
		borderWidth: 1
	},
	searchInput: { flex: 1, paddingVertical: 0 },
	sectionHead: { paddingHorizontal: 18, paddingTop: 18, paddingBottom: 4 },
	row: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 10,
		paddingVertical: 11,
		paddingHorizontal: 18,
		borderBottomWidth: 1
	},
	rowText: { flex: 1, gap: 2 },
	center: { padding: spacing.xl, alignItems: 'center' },
	listContent: { paddingBottom: spacing.lg },
	footer: { borderTopWidth: 1, paddingTop: spacing.md },
	elsewhere: { paddingHorizontal: 18, gap: 2 }
});
