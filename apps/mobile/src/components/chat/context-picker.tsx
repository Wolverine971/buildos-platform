// apps/mobile/src/components/chat/context-picker.tsx
// The opening screen when chat is opened from Today or the Workspace, as on the website: one
// screen, "What do you want to talk about?": Everything (Workspace chat), then the
// Workspace's own project tiles. A tap on a tile zooms into that project; a folder opens in
// place, under its row (its main project and the projects inside), so nothing moves to
// another screen. A chat left by zooming out of it is one tap away at the top.
import type { ChatSummary, DesktopProject } from '@buildos/api-client';
import { memo, useMemo, useState } from 'react';
import {
	type GestureResponderEvent,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View
} from 'react-native';

import {
	BoltMark,
	BoltSpinner,
	ChevronLeft,
	ChevronRight,
	FolderOpen,
	MicroLabel,
	playHaptic,
	ProjectTile,
	Search,
	X
} from '@/components/kit';
import type { ZoomOrigin } from '@/hooks/use-zoom';
import { gridLines, openingTiles } from '@/lib/chat/zoom';
import { gridColumns } from '@/lib/desktop';
import { useInk } from '@/providers/theme-provider';
import { radius, spacing, typeScale, withAlpha } from '@/theme';

import { tapPoint } from './chat-path';
import { timeAgo } from './history-sheet';

/** An earlier chat to pick up: title and when. */
export const EarlierChatRow = memo(function EarlierChatRow({
	chat,
	onPress
}: {
	chat: ChatSummary;
	onPress: () => void;
}) {
	const { colors } = useInk();
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={`Pick up “${chat.title}”`}
			onPress={() => {
				playHaptic('selection');
				onPress();
			}}
			style={({ pressed }) => [
				styles.earlier,
				{ borderBottomColor: withAlpha(colors.border, 0.7) },
				pressed && { backgroundColor: colors.muted }
			]}
		>
			<View style={styles.earlierText}>
				<Text
					numberOfLines={1}
					maxFontSizeMultiplier={1.4}
					style={[typeScale.row, { color: colors.foreground }]}
				>
					{chat.title}
				</Text>
				<Text
					numberOfLines={1}
					maxFontSizeMultiplier={1.4}
					style={[typeScale.small, { color: colors.mutedForeground }]}
				>
					{[timeAgo(chat.last_activity_at), chat.focus_label].filter(Boolean).join(' · ')}
				</Text>
			</View>
			<ChevronRight size={15} color={colors.mutedForeground} />
		</Pressable>
	);
});

export function EarlierChats({
	chats,
	loading,
	limit = 3,
	heading = 'Pick up where you left off',
	onOpen
}: {
	chats: ChatSummary[] | undefined;
	loading: boolean;
	limit?: number;
	heading?: string;
	onOpen: (sessionId: string) => void;
}) {
	const shown = (chats ?? []).slice(0, limit);
	if (!loading && shown.length === 0) return null;
	return (
		<View style={styles.earlierBlock}>
			<MicroLabel style={styles.earlierHead}>{heading}</MicroLabel>
			{loading && shown.length === 0 ? (
				<BoltSpinner
					size={18}
					label="Loading earlier chats"
					style={styles.earlierSpinner}
				/>
			) : (
				shown.map((chat) => (
					<EarlierChatRow key={chat.id} chat={chat} onPress={() => onOpen(chat.id)} />
				))
			)}
		</View>
	);
}

export type ContextPickerProps = {
	projects: DesktopProject[] | undefined;
	projectsLoading: boolean;
	earlierChats: ChatSummary[] | undefined;
	earlierLoading: boolean;
	query: string;
	onQuery: (value: string) => void;
	/** The folder open under its row, if any (the screen above owns it, so zooming out can open one). */
	openFolderId: string | null;
	onToggleFolder: (folderId: string | null) => void;
	onEverything: (origin: ZoomOrigin) => void;
	onProject: (project: DesktopProject, origin: ZoomOrigin) => void;
	onOpenChat: (sessionId: string) => void;
	/** A chat left by zooming out of it. */
	returnTo?: { title: string; onReturn: () => void } | null;
};

const TILE = 62;

export function ContextPicker({
	projects,
	projectsLoading,
	earlierChats,
	earlierLoading,
	query,
	onQuery,
	openFolderId,
	onToggleFolder,
	onEverything,
	onProject,
	onOpenChat,
	returnTo
}: ContextPickerProps) {
	const ink = useInk();
	const { colors } = ink;
	const [width, setWidth] = useState(0);
	const columns = gridColumns(width);
	const { tiles, inside, parentNames, searching } = useMemo(
		() => openingTiles(projects, query),
		[projects, query]
	);
	const lines = useMemo(
		() => gridLines(tiles, columns, searching ? null : openFolderId),
		[tiles, columns, searching, openFolderId]
	);
	const cell = `${100 / columns}%` as const;

	const tileCell = (project: DesktopProject, meta: string | null, asFolder: boolean) => {
		const children = asFolder ? (inside.get(project.id) ?? []) : [];
		const open = children.length > 0 && openFolderId === project.id;
		return (
			<View key={project.id} style={{ width: cell }}>
				<Pressable
					accessibilityRole="button"
					accessibilityLabel={
						children.length
							? `${project.name}: folder with ${children.length} ${children.length === 1 ? 'project' : 'projects'} inside`
							: `Chat about ${project.name}`
					}
					accessibilityState={children.length ? { expanded: open } : undefined}
					onPress={(event: GestureResponderEvent) => {
						playHaptic('selection');
						if (children.length) onToggleFolder(open ? null : project.id);
						else onProject(project, tapPoint(event));
					}}
					style={({ pressed }) => [
						styles.tile,
						open && {
							backgroundColor: withAlpha(colors.accent, 0.1),
							borderColor: withAlpha(colors.accent, 0.35)
						},
						pressed && !open && { backgroundColor: colors.muted }
					]}
				>
					<ProjectTile project={project} size={TILE} hasChildren={children.length > 0} />
					<Text
						numberOfLines={2}
						maxFontSizeMultiplier={1.3}
						style={[styles.tileLabel, { color: colors.foreground }]}
					>
						{project.name}
					</Text>
					{children.length ? (
						<View style={styles.metaRow}>
							<FolderOpen size={11} color={colors.mutedForeground} />
							<Text
								maxFontSizeMultiplier={1.2}
								style={[styles.meta, { color: colors.mutedForeground }]}
							>
								{children.length + 1} projects
							</Text>
						</View>
					) : meta ? (
						<Text
							numberOfLines={1}
							maxFontSizeMultiplier={1.2}
							style={[styles.meta, { color: colors.mutedForeground }]}
						>
							{meta}
						</Text>
					) : null}
				</Pressable>
			</View>
		);
	};

	return (
		<ScrollView
			style={styles.fill}
			keyboardShouldPersistTaps="handled"
			keyboardDismissMode="on-drag"
			contentContainerStyle={styles.content}
		>
			{returnTo ? (
				<Pressable
					accessibilityRole="button"
					accessibilityLabel={`Back to the chat about ${returnTo.title}`}
					onPress={() => {
						playHaptic('selection');
						returnTo.onReturn();
					}}
					style={({ pressed }) => [
						styles.returnChip,
						{
							backgroundColor: pressed ? colors.muted : colors.card,
							borderColor: colors.border
						}
					]}
				>
					<ChevronLeft size={14} color={colors.mutedForeground} />
					<Text
						numberOfLines={1}
						maxFontSizeMultiplier={1.3}
						style={[
							typeScale.small,
							styles.returnText,
							{ color: colors.mutedForeground }
						]}
					>
						Back to the chat about {returnTo.title}
					</Text>
				</Pressable>
			) : null}
			<Text
				accessibilityRole="header"
				maxFontSizeMultiplier={1.4}
				style={[typeScale.title, styles.heading, { color: colors.foreground }]}
			>
				What do you want to talk about?
			</Text>

			<Pressable
				accessibilityRole="button"
				accessibilityLabel="Everything: chat across all your projects, notes and what's coming up"
				onPress={(event) => {
					playHaptic('selection');
					onEverything(tapPoint(event));
				}}
				style={({ pressed }) => [
					styles.card,
					{
						backgroundColor: pressed
							? withAlpha(colors.accent, 0.12)
							: withAlpha(colors.accent, 0.05),
						borderColor: withAlpha(colors.accent, 0.5),
						boxShadow: ink.shadows.ink
					}
				]}
			>
				<View
					style={[styles.cardGlyph, { backgroundColor: withAlpha(colors.accent, 0.15) }]}
				>
					<BoltMark size={18} />
				</View>
				<View style={styles.cardText}>
					<Text
						maxFontSizeMultiplier={1.4}
						style={[typeScale.section, { color: colors.foreground }]}
					>
						Everything
					</Text>
					<Text
						maxFontSizeMultiplier={1.4}
						style={[typeScale.meta, { color: colors.mutedForeground }]}
					>
						All your projects, notes and what's coming up.
					</Text>
				</View>
				<ChevronRight size={16} color={colors.mutedForeground} />
			</Pressable>

			<View style={styles.projectsHead}>
				<MicroLabel accessibilityRole="header">
					{tiles.length && !searching
						? `Or one project · ${tiles.length}`
						: 'Or one project'}
				</MicroLabel>
			</View>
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
					onChangeText={onQuery}
					placeholder="Find a project"
					placeholderTextColor={colors.mutedForeground}
					accessibilityLabel="Find a project"
					autoCorrect={false}
					returnKeyType="search"
					clearButtonMode="while-editing"
					maxFontSizeMultiplier={1.4}
					style={[typeScale.row, styles.searchInput, { color: colors.foreground }]}
				/>
			</View>

			<View onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}>
				{projectsLoading && tiles.length === 0 ? (
					<View style={styles.center}>
						<BoltSpinner size={26} label="Loading your projects" />
					</View>
				) : tiles.length === 0 ? (
					<Text
						maxFontSizeMultiplier={1.4}
						style={[typeScale.row, styles.none, { color: colors.mutedForeground }]}
					>
						{searching
							? `No project called “${query.trim()}”.`
							: 'No active projects. Chat about everything, or start one from a capture.'}
					</Text>
				) : (
					lines.map((line) =>
						line.kind === 'row' ? (
							<View key={line.key} style={styles.row}>
								{line.tiles.map((project) =>
									tileCell(
										project,
										searching
											? parentNames.get(project.id)
												? `in ${parentNames.get(project.id)}`
												: null
											: null,
										!searching
									)
								)}
							</View>
						) : (
							<View key={line.key} style={styles.panelWrap}>
								{/* The notch: a small arrow up at the folder this opened out of. */}
								<View
									style={[
										styles.notch,
										{
											left: `${((line.column + 0.5) / columns) * 100}%`,
											backgroundColor: colors.card,
											borderColor: withAlpha(colors.accent, 0.35)
										}
									]}
								/>
								<View
									accessibilityLabel={`Inside ${line.folder.name}`}
									style={[
										styles.panel,
										{
											backgroundColor: colors.card,
											borderColor: withAlpha(colors.accent, 0.35)
										}
									]}
								>
									<View style={styles.panelHead}>
										<Text
											numberOfLines={1}
											maxFontSizeMultiplier={1.3}
											style={[
												typeScale.small,
												styles.panelTitle,
												{ color: colors.mutedForeground }
											]}
										>
											<Text
												style={{
													color: colors.foreground,
													fontWeight: '600'
												}}
											>
												{line.folder.name}
											</Text>
											: the main project, or one inside
										</Text>
										<Pressable
											accessibilityRole="button"
											accessibilityLabel={`Close ${line.folder.name}`}
											hitSlop={10}
											onPress={() => {
												playHaptic('selection');
												onToggleFolder(null);
											}}
										>
											<X size={14} color={colors.mutedForeground} />
										</Pressable>
									</View>
									<View style={styles.row}>
										{tileCell(line.folder, 'Main project', false)}
										{(inside.get(line.folder.id) ?? []).map((project) =>
											tileCell(project, null, false)
										)}
									</View>
								</View>
							</View>
						)
					)
				)}
			</View>

			<EarlierChats
				chats={earlierChats}
				loading={earlierLoading}
				heading="Recent Workspace chats"
				onOpen={onOpenChat}
			/>
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	fill: { flex: 1 },
	content: { paddingHorizontal: 14, paddingTop: 16, paddingBottom: spacing.xl },
	heading: { paddingHorizontal: 4 },
	returnChip: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 4,
		alignSelf: 'flex-start',
		maxWidth: '100%',
		marginBottom: 12,
		paddingLeft: 8,
		paddingRight: 12,
		paddingVertical: 6,
		borderRadius: 999,
		borderWidth: 1
	},
	returnText: { flexShrink: 1 },
	card: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 12,
		marginTop: 12,
		paddingHorizontal: 14,
		paddingVertical: 13,
		borderRadius: radius.md,
		borderWidth: 1
	},
	cardGlyph: {
		width: 40,
		height: 40,
		borderRadius: 11,
		alignItems: 'center',
		justifyContent: 'center'
	},
	cardText: { flex: 1, gap: 2 },
	projectsHead: { paddingHorizontal: 4, marginTop: spacing.xl, marginBottom: 8 },
	search: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 8,
		paddingHorizontal: 12,
		height: 44,
		marginBottom: 6,
		borderRadius: radius.md,
		borderWidth: 1
	},
	searchInput: { flex: 1, paddingVertical: 0 },
	row: { flexDirection: 'row', flexWrap: 'wrap' },
	tile: {
		alignItems: 'center',
		gap: 6,
		paddingTop: 10,
		paddingBottom: 8,
		paddingHorizontal: 3,
		borderRadius: 12,
		borderWidth: 1,
		borderColor: 'transparent'
	},
	tileLabel: { maxWidth: 86, fontSize: 12.5, lineHeight: 16, textAlign: 'center' },
	metaRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: -3 },
	meta: { marginTop: -3, maxWidth: 86, fontSize: 11, lineHeight: 14, textAlign: 'center' },
	panelWrap: { paddingTop: 7, marginBottom: 6 },
	notch: {
		position: 'absolute',
		top: 1,
		width: 13,
		height: 13,
		marginLeft: -6.5,
		transform: [{ rotate: '45deg' }],
		borderLeftWidth: 1,
		borderTopWidth: 1,
		zIndex: 1
	},
	panel: {
		borderRadius: 14,
		borderWidth: 1,
		paddingTop: 8,
		paddingHorizontal: 4,
		paddingBottom: 4
	},
	panelHead: {
		flexDirection: 'row',
		alignItems: 'center',
		justifyContent: 'space-between',
		gap: 8,
		paddingHorizontal: 6
	},
	panelTitle: { flex: 1 },
	center: { padding: spacing.xl, alignItems: 'center' },
	none: { paddingHorizontal: 4, paddingVertical: spacing.lg, textAlign: 'center' },
	earlierBlock: { marginTop: spacing.xl },
	earlierHead: { paddingHorizontal: 4, marginBottom: 4 },
	earlierSpinner: { marginTop: 10, alignSelf: 'flex-start', marginLeft: 4 },
	earlier: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 10,
		paddingVertical: 11,
		paddingHorizontal: 4,
		borderBottomWidth: 1
	},
	earlierText: { flex: 1, gap: 2 }
});
