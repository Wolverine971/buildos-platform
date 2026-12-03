// apps/mobile/src/app/chat.tsx
import { router, Stack, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	Animated,
	FlatList,
	type NativeScrollEvent,
	type NativeSyntheticEvent,
	Pressable,
	StyleSheet,
	Text,
	View
} from 'react-native';

import type { DesktopProject } from '@buildos/api-client';

import { ChangesBlock } from '@/components/chat/changes-row';
import { ChatActionsContext } from '@/components/chat/chat-actions';
import { ChatPath } from '@/components/chat/chat-path';
import { ContinueChip } from '@/components/chat/continue-chip';
import { Composer } from '@/components/chat/composer';
import { ContextPicker, EarlierChats } from '@/components/chat/context-picker';
import { FocusSheet, ProjectPicker } from '@/components/chat/focus-sheet';
import { HistorySheet } from '@/components/chat/history-sheet';
import { PendingChangeStrip } from '@/components/chat/pending-change-strip';
import { ProposalCardRow } from '@/components/chat/proposal-card';
import { AssistantText, UserBubble, WorkBlock } from '@/components/chat/rows';
import {
	BoltMark,
	BoltSpinner,
	ChevronDown,
	Clock,
	NavBar,
	NavKey,
	playHaptic,
	ProjectTile,
	RoundKey,
	Sheet,
	SquarePen
} from '@/components/kit';
import { useChat, useChatSessions } from '@/hooks/use-chat';
import { useDesktop } from '@/hooks/use-desktop';
import { useZoom, type ZoomOrigin } from '@/hooks/use-zoom';
import { api } from '@/lib/api';
import { type CreatedEntity, entityWebPath } from '@/lib/chat/changes';
import {
	type ChatFocus,
	type ChatTarget,
	describeTarget,
	GLOBAL_TARGET,
	parseTargetParams,
	targetLabel
} from '@/lib/chat/context';
import {
	aboutChat,
	chatPath,
	folderOf,
	folderToReveal,
	nowAbout,
	type PathStep,
	upOneStep
} from '@/lib/chat/zoom';
import { demoChats, demoHasSession, parseDemoParam } from '@/lib/chat/demo';
import { FOLLOW_THRESHOLD, showJumpToLatest } from '@/lib/chat/list-follow';
import { type ChatStage, initialStage } from '@/lib/chat/opening';
import type { ChatRow, WorkRow } from '@/lib/chat/session-store';
import { continueTarget } from '@/lib/chat/turn-view';
import { setReaderWalk } from '@/lib/reader-walk';
import { OPEN_PROJECT_PARAM } from '@/lib/routes';
import { openWebPage } from '@/lib/web-pages';
import { useInk } from '@/providers/theme-provider';
import { spacing, typeScale, withAlpha } from '@/theme';

const DEV = typeof __DEV__ !== 'undefined' && __DEV__;

/** "Now about …": where the chat widened or narrowed mid-conversation. On screen only. */
type MarkRow = { kind: 'mark'; id: string; text: string };
type ListRow = ChatRow | MarkRow;
type FocusMark = {
	id: string;
	text: string;
	/** Rows in the chat when it was made. */ atCount: number;
};

function MarkLine({ text }: { text: string }) {
	const { colors } = useInk();
	return (
		<View style={styles.mark} accessibilityRole="text">
			<View style={[styles.markRule, { backgroundColor: colors.border }]} />
			<Text
				maxFontSizeMultiplier={1.3}
				style={[typeScale.small, { color: colors.mutedForeground }]}
			>
				{text}
			</Text>
			<View style={[styles.markRule, { backgroundColor: colors.border }]} />
		</View>
	);
}

function renderRow({ item }: { item: ListRow }) {
	switch (item.kind) {
		case 'mark':
			return <MarkLine text={item.text} />;
		case 'user':
			return <UserBubble row={item} />;
		case 'work':
			return <WorkBlock row={item} />;
		case 'assistant':
			return <AssistantText row={item} />;
		case 'card':
			return <ProposalCardRow row={item} />;
		case 'changes':
			return <ChangesBlock row={item} />;
	}
}

const keyOf = (row: ListRow) => row.id;

/** The chat's rows with the "Now about …" lines placed where they were made. */
function withMarks(rows: readonly ChatRow[], marks: readonly FocusMark[]): ListRow[] {
	if (!marks.length) return [...rows];
	const list: ListRow[] = [];
	const placed = (count: number) =>
		marks
			.filter((mark) => mark.atCount === count)
			.forEach((mark) => list.push({ kind: 'mark', id: mark.id, text: mark.text }));
	rows.forEach((row, index) => {
		list.push(row);
		placed(index + 1);
	});
	marks
		.filter((mark) => mark.atCount > rows.length)
		.forEach((mark) => list.push({ kind: 'mark', id: mark.id, text: mark.text }));
	return list;
}

/**
 * Chat with BuildOS, full screen over whatever was open, the way the website's phone view
 * does it. It always knows what it is about, and moving between what it is about reads as one
 * zoom, as on the website: the opening screen (Everything, or a project's tile; a folder opens
 * in place), a project's "what in it" screen, then the chat. The path under the nav bar says
 * where you are (Everything › Folder › Project › one thing in it): an earlier step zooms out
 * to it, the step you are on opens what is inside, and the key in front goes up exactly one
 * step. Inside a project, widening or narrowing keeps the same chat (the server never lets a
 * chat change project, only its focus); zooming out past the project starts a new one, and
 * the opening screen links back to the one you left.
 *
 * Layout: the list is inverted (offset 0 = the newest row), so when the keyboard lifts the
 * composer and the list shrinks, the newest messages stay in view with no scroll math; new
 * text grows at the bottom edge while the person is there and leaves them alone if they have
 * scrolled back (a jump key brings them down). Dev: `?demo=pick|projects|history|streaming|
 * done|live|card|focus` and `?autofocus=1` show every state without sending a turn
 * (lib/chat/demo.ts).
 */
export default function ChatScreen() {
	const params = useLocalSearchParams<{
		context?: string;
		projectId?: string;
		projectName?: string;
		sessionId?: string;
		from?: string;
		focusKind?: string;
		focusId?: string;
		focusName?: string;
		demo?: string;
		autofocus?: string;
		history?: string;
		/** Words to put in the box (not sent), with the keyboard up. */
		draft?: string;
	}>();
	const openedWith = useMemo(
		() => parseTargetParams(params),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[
			params.context,
			params.projectId,
			params.projectName,
			params.focusKind,
			params.focusId,
			params.focusName
		]
	);
	const demo = DEV ? parseDemoParam(params.demo) : null;
	const openedSession = typeof params.sessionId === 'string' ? params.sessionId : null;
	const draft = typeof params.draft === 'string' && params.draft.trim() ? params.draft : null;
	// What this chat is about. Starts from how it was opened; the picker and the focus sheet
	// change it, and every send reads it (hooks/use-chat.ts).
	const [target, setTarget] = useState<ChatTarget>(openedWith);
	const [stage, setStage] = useState<ChatStage>(() =>
		initialStage({ target: openedWith, sessionId: openedSession, demo, draft })
	);
	const [focusOpen, setFocusOpen] = useState(demo === 'focus');
	const [query, setQuery] = useState('');
	const [openFolderId, setOpenFolderId] = useState<string | null>(null);
	/** A chat left by zooming out of it: the opening screen offers one tap back into it. */
	const [leftChat, setLeftChat] = useState<{
		sessionId: string;
		target: ChatTarget;
		title: string;
	} | null>(null);
	const [marks, setMarks] = useState<FocusMark[]>([]);
	const { zoom, style: zoomStyle, stageRef, onLayout: onStageLayout } = useZoom();
	/** Where each project's tile was tapped, so zooming back out settles toward it. */
	const tappedAt = useRef(new Map<string, ZoomOrigin>());
	// Opened again with other params while mounted (a deep link): start over from them.
	useEffect(() => {
		setTarget(openedWith);
		setStage(initialStage({ target: openedWith, sessionId: openedSession, demo, draft }));
		setFocusOpen(demo === 'focus');
	}, [openedWith, openedSession, demo, draft]);
	// Any value focuses; a new value re-focuses, so screenshots can reopen the keyboard.
	const autoFocus =
		DEV && typeof params.autofocus === 'string' ? params.autofocus : draft ? 'draft' : null;
	const chat = useChat(target, openedSession, { demo });
	const desktop = useDesktop();
	const { colors } = useInk();
	const [history, setHistory] = useState(false);
	useEffect(() => {
		if (DEV && typeof params.history === 'string') setHistory(params.history === '1');
	}, [params.history]);
	const [jump, setJump] = useState(false);
	const listRef = useRef<FlatList<ListRow>>(null);
	const label = targetLabel(target);
	const from =
		typeof params.from === 'string' && params.from ? params.from : targetLabel(openedWith);
	const streaming = chat.activeTurn !== null;
	const described = describeTarget(target);
	const empty = chat.rows.length === 0;
	// A new chat has none of the old one's "Now about" lines.
	useEffect(() => setMarks([]), [chat.sessionId]);
	const newestFirst = useMemo(() => withMarks(chat.rows, marks).reverse(), [chat.rows, marks]);
	const projects = desktop.data?.projects;
	const tileOf = useCallback(
		(id: string): DesktopProject | null =>
			projects?.find((project) => project.id === id) ?? null,
		[projects]
	);
	const leadTile = target.type === 'project' ? tileOf(target.projectId) : null;
	// A saved chat counts as a conversation even before its rows load: going up never empties it.
	const hasConversation = !empty || Boolean(chat.sessionId);
	const zoomState = { stage, target, hasMessages: hasConversation, pickerOpen: focusOpen };
	const path = chatPath(
		zoomState,
		target.type === 'project' ? folderOf(projects, target.projectId) : null
	);
	const stepUp = upOneStep(zoomState);
	const { chooseProposal, undoProposal, undoChange } = chat;
	// Website pages open signed in (a one-time handoff code); a plain open is the fallback.
	const openOnWeb = useCallback((path: string) => {
		void openWebPage(path, {
			createHandoff: (input) => api.auth.createHandoff(input),
			open: (url) => WebBrowser.openBrowserAsync(url)
		}).catch(() => WebBrowser.openBrowserAsync(`${api.baseUrl}${path}`));
	}, []);
	// What the agent made or edited: tasks and docs in the reader over the chat, a project on
	// its page (the chat closes), the kinds the phone has no screen for on the website.
	const openEntity = useCallback(
		(entity: CreatedEntity) => {
			if (entity.kind === 'task' || entity.kind === 'document') {
				setReaderWalk(null);
				router.push({ pathname: '/reader', params: { kind: entity.kind, id: entity.id } });
				return;
			}
			if (entity.kind === 'project') {
				router.navigate({
					pathname: '/(tabs)/(workspace)/projects',
					params: { [OPEN_PROJECT_PARAM]: entity.id }
				});
				return;
			}
			const path = entityWebPath(entity);
			if (path) openOnWeb(path);
		},
		[openOnWeb]
	);
	const sessionProject = useMemo(
		() =>
			target.type === 'project' ? { id: target.projectId, name: target.projectName } : null,
		[target]
	);
	const actions = useMemo(
		() => ({
			chooseProposal,
			undoProposal,
			undoChange,
			openEntity,
			openOnWeb,
			turnActive: streaming,
			sessionProject
		}),
		[chooseProposal, undoProposal, undoChange, openEntity, openOnWeb, streaming, sessionProject]
	);
	// "Continue in X": a Workspace chat whose last finished turn was clearly about one project.
	const continueIn = useMemo(
		() =>
			target.type === 'global' && !streaming && chat.sessionId
				? continueTarget(latestWork(chat.rows))
				: null,
		[chat.rows, chat.sessionId, streaming, target.type]
	);
	const [moving, setMoving] = useState(false);
	const [moveError, setMoveError] = useState<string | null>(null);
	useEffect(() => setMoveError(null), [continueIn?.id]);
	const continueInProject = useCallback(async () => {
		const sessionId = chat.sessionId;
		if (!continueIn || !sessionId || moving) return;
		setMoving(true);
		setMoveError(null);
		try {
			// The demo chat has no stored session to move; it only switches context.
			if (sessionId !== 'demo') await api.chat.moveToProject(sessionId, continueIn.id);
			playHaptic('success');
			setTarget({ type: 'project', projectId: continueIn.id, projectName: continueIn.name });
		} catch (error) {
			setMoveError(
				error instanceof Error && error.message
					? error.message
					: 'Could not move this chat. Try again.'
			);
		} finally {
			setMoving(false);
		}
	}, [chat.sessionId, continueIn, moving]);
	// Scripted earlier chats for the demo states that show a conversation; `idle` and the
	// opening screens list the real ones.
	const demoHistory = useMemo(
		() => (demo && demoHasSession(demo) ? demoChats(Date.now()) : undefined),
		[demo]
	);
	// Earlier chats: the Workspace's on the picker, the chosen context's on an empty chat.
	const workspaceChats = useChatSessions(GLOBAL_TARGET, stage === 'pick' && !demoHistory);
	const contextChats = useChatSessions(
		target,
		stage === 'chat' && empty && !chat.loading && !demoHistory
	);

	const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
		const next = showJumpToLatest(event.nativeEvent.contentOffset.y);
		setJump((current) => (current === next ? current : next));
	}, []);
	const jumpToLatest = () => listRef.current?.scrollToOffset({ offset: 0, animated: true });

	// ---------- The zoom ----------

	const chooseEverything = (origin: ZoomOrigin) => {
		setLeftChat(null);
		setTarget(GLOBAL_TARGET);
		setQuery('');
		setStage('chat');
		zoom('in', origin);
	};
	const chooseProject = (project: DesktopProject, origin: ZoomOrigin) => {
		setLeftChat(null);
		tappedAt.current.set(project.id, origin);
		setTarget({ type: 'project', projectId: project.id, projectName: project.name });
		setQuery('');
		setStage('project');
		zoom('in', origin);
	};
	/** From a project's "what in it" screen into the chat about it (or one thing in it). */
	const enterChat = (focus: ChatFocus | null, origin: ZoomOrigin) => {
		if (target.type !== 'project') return;
		setTarget({ ...target, focus: focus ?? undefined });
		setStage('chat');
		zoom(focus ? 'in' : 'fade', origin);
	};
	/**
	 * Out to the opening screen. From a chat with a conversation this starts a new chat (a
	 * chat stays about the project it began in); the one you left is linked from the top.
	 */
	const zoomOutToStart = (revealProjectId: string | null) => {
		if (streaming) return;
		if (hasConversation) {
			if (chat.sessionId) {
				setLeftChat({
					sessionId: chat.sessionId,
					target,
					title: aboutChat(target).title.replace(/^All of /, '')
				});
			}
			chat.startNew();
		}
		setFocusOpen(false);
		setOpenFolderId(folderToReveal(projects, revealProjectId));
		setTarget(GLOBAL_TARGET);
		setStage('pick');
		zoom('out', revealProjectId ? tappedAt.current.get(revealProjectId) : null);
	};
	const backToProject = (origin: ZoomOrigin) => {
		if (target.type !== 'project') return;
		setTarget({ ...target, focus: undefined });
		setStage('project');
		zoom('out', origin);
	};
	/** Widen or narrow the same chat; a line in the conversation marks where. */
	const refocus = (next: ChatFocus | null) => {
		if (target.type !== 'project') return;
		setFocusOpen(false);
		const changed = (next?.id ?? null) !== (target.focus?.id ?? null);
		const nextTarget: ChatTarget = { ...target, focus: next ?? undefined };
		setTarget(nextTarget);
		if (changed && !empty) {
			setMarks((current) => [
				...current,
				{ id: `mark-${Date.now()}`, text: nowAbout(nextTarget), atCount: chat.rows.length }
			]);
		}
		zoom('fade');
	};
	const goUp = (origin: ZoomOrigin) => {
		if (!stepUp || streaming) return;
		if (stepUp.to === 'close-picker') setFocusOpen(false);
		else if (stepUp.to === 'project') backToProject(origin);
		else zoomOutToStart(stepUp.revealProjectId);
	};
	const onStep = (step: PathStep, origin: ZoomOrigin) => {
		if (streaming || !step.action) return;
		switch (step.action.do) {
			case 'start':
				zoomOutToStart(step.action.revealProjectId);
				return;
			case 'widen':
				refocus(null);
				return;
			case 'project':
				backToProject(origin);
				return;
			case 'inside':
				setFocusOpen(true);
				return;
		}
	};
	const returnToLeft = () => {
		const left = leftChat;
		if (!left) return;
		setLeftChat(null);
		setTarget(left.target);
		setStage('chat');
		chat.open(left.sessionId);
		zoom('in');
	};
	const openEarlier = (id: string) => {
		setHistory(false);
		setStage('chat');
		chat.open(id);
	};

	const pathBar = (
		<ChatPath
			steps={path}
			lead={leadTile}
			canGoUp={stepUp !== null}
			disabled={streaming}
			onUp={goUp}
			onStep={onStep}
		/>
	);

	if (stage !== 'chat') {
		const onProject = stage === 'project' && target.type === 'project';
		return (
			<View style={[styles.root, { backgroundColor: colors.bench }]}>
				<Stack.Screen options={{ title: 'Chat' }} />
				<NavBar back={{ label: from, onPress: () => router.back() }} />
				<Sheet style={styles.sheet}>
					{pathBar}
					<View style={styles.body} ref={stageRef} onLayout={onStageLayout}>
						<Animated.View style={zoomStyle}>
							{onProject ? (
								<ProjectPicker
									projectId={target.projectId}
									projectName={target.projectName}
									tile={leadTile}
									current={target.focus}
									onSelect={enterChat}
								/>
							) : (
								<ContextPicker
									projects={projects}
									projectsLoading={desktop.isPending}
									earlierChats={demoHistory ?? workspaceChats.data?.chats}
									earlierLoading={workspaceChats.isPending && !demoHistory}
									query={query}
									onQuery={setQuery}
									openFolderId={openFolderId}
									onToggleFolder={setOpenFolderId}
									onEverything={chooseEverything}
									onProject={chooseProject}
									onOpenChat={(id) => {
										setLeftChat(null);
										setTarget(GLOBAL_TARGET);
										openEarlier(id);
									}}
									returnTo={
										leftChat
											? { title: leftChat.title, onReturn: returnToLeft }
											: null
									}
								/>
							)}
						</Animated.View>
					</View>
				</Sheet>
			</View>
		);
	}

	return (
		<ChatActionsContext value={actions}>
			<View style={[styles.root, { backgroundColor: colors.bench }]}>
				<Stack.Screen options={{ title: `Chat · ${label}` }} />
				<NavBar
					back={{ label: from, onPress: () => router.back() }}
					right={
						<>
							<NavKey
								icon={Clock}
								accessibilityLabel="Earlier chats"
								accessibilityHint={`Chats about ${label}`}
								onPress={() => setHistory(true)}
							/>
							<NavKey
								icon={SquarePen}
								accessibilityLabel="New chat"
								accessibilityHint={`A fresh chat about ${label}`}
								disabled={!chat.sessionId}
								onPress={chat.startNew}
							/>
						</>
					}
				/>
				<Sheet style={styles.sheet}>
					{pathBar}
					<View style={styles.body} ref={stageRef} onLayout={onStageLayout}>
						<Animated.View style={zoomStyle}>
							{chat.loading && empty ? (
								<View style={styles.center}>
									<BoltSpinner size={28} label="Opening this chat" />
								</View>
							) : empty ? (
								<View style={styles.empty}>
									{/* What it is about, led by the tile that brought you here */}
									<View style={styles.about}>
										{leadTile ? (
											<ProjectTile project={leadTile} size={48} />
										) : (
											<View
												style={[
													styles.aboutIcon,
													{
														backgroundColor: withAlpha(
															colors.accent,
															0.15
														)
													}
												]}
											>
												<BoltMark size={20} />
											</View>
										)}
										<View style={styles.aboutText}>
											<Text
												numberOfLines={2}
												maxFontSizeMultiplier={1.4}
												style={[
													typeScale.title,
													{ color: colors.foreground }
												]}
											>
												{aboutChat(target).title}
											</Text>
											<Text
												maxFontSizeMultiplier={1.5}
												style={[
													typeScale.meta,
													{ color: colors.mutedForeground }
												]}
											>
												{aboutChat(target).subtitle} I can change things
												too; you see every step.
											</Text>
										</View>
									</View>
									<EarlierChats
										chats={demoHistory ?? contextChats.data?.chats}
										loading={contextChats.isPending && !demoHistory}
										onOpen={openEarlier}
									/>
								</View>
							) : (
								<FlatList
									ref={listRef}
									inverted
									data={newestFirst}
									keyExtractor={keyOf}
									renderItem={renderRow}
									// Inverted: the header sits under the newest message.
									ListHeaderComponent={
										continueIn ? (
											<ContinueChip
												name={continueIn.name}
												busy={moving}
												error={moveError}
												onPress={() => void continueInProject()}
											/>
										) : undefined
									}
									contentContainerStyle={styles.list}
									maintainVisibleContentPosition={{
										minIndexForVisible: 0,
										autoscrollToTopThreshold: FOLLOW_THRESHOLD
									}}
									onScroll={onScroll}
									scrollEventThrottle={100}
									keyboardDismissMode="interactive"
									keyboardShouldPersistTaps="handled"
									automaticallyAdjustKeyboardInsets={false}
									contentInsetAdjustmentBehavior="never"
									initialNumToRender={12}
									windowSize={7}
									// Text selection needs the row to stay mounted.
									removeClippedSubviews={false}
									extraData={streaming}
								/>
							)}
						</Animated.View>
						{jump && !empty ? (
							<RoundKey
								icon={ChevronDown}
								tone="outline"
								size={36}
								iconSize={18}
								haptic="selection"
								accessibilityLabel="Jump to the latest"
								onPress={jumpToLatest}
								style={styles.jump}
							/>
						) : null}
					</View>
					<Composer
						busy={streaming}
						onSend={chat.send}
						onStop={() => void chat.stop()}
						error={chat.error}
						onDismissError={chat.clearError}
						placeholder={`Ask about ${described.title}`}
						autoFocus={autoFocus}
						initialText={draft}
						imageProjectId={target.type === 'project' ? target.projectId : null}
						above={
							chat.pendingChange ? (
								<PendingChangeStrip
									view={chat.pendingChange}
									busy={chat.pendingBusy}
									disabled={streaming}
									onFinish={() => void chat.finishPendingChange()}
									onDismiss={() => void chat.dismissPendingChange()}
								/>
							) : null
						}
					/>
				</Sheet>
				<HistorySheet
					visible={history}
					target={target}
					currentSessionId={chat.sessionId}
					chats={demoHistory}
					onClose={() => setHistory(false)}
					onOpen={openEarlier}
				/>
				{target.type === 'project' ? (
					<FocusSheet
						visible={focusOpen}
						projectId={target.projectId}
						projectName={target.projectName}
						tile={leadTile}
						current={target.focus}
						onSelect={refocus}
						onSomethingElse={() => zoomOutToStart(target.projectId)}
						onClose={() => setFocusOpen(false)}
					/>
				) : null}
			</View>
		</ChatActionsContext>
	);
}

/** The newest turn's work row, unless the person has written since (then no chip). */
function latestWork(rows: readonly ChatRow[]): WorkRow | null {
	for (let index = rows.length - 1; index >= 0; index -= 1) {
		const row = rows[index]!;
		if (row.kind === 'user') return null;
		if (row.kind === 'work') return row;
	}
	return null;
}

const styles = StyleSheet.create({
	root: { flex: 1 },
	sheet: { flex: 1 },
	context: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 7,
		paddingHorizontal: 14,
		paddingVertical: 9,
		borderBottomWidth: 1
	},
	contextText: { flexShrink: 1 },
	contextEnd: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 2 },
	body: { flex: 1 },
	// Inverted: paddingTop is the gap above the composer, paddingBottom the gap under the header.
	list: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 12, gap: 16 },
	center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
	empty: { flex: 1, justifyContent: 'flex-end', paddingBottom: 10 },
	about: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: 12,
		padding: 18,
		paddingBottom: 6
	},
	aboutIcon: {
		width: 48,
		height: 48,
		borderRadius: 11,
		alignItems: 'center',
		justifyContent: 'center'
	},
	aboutText: { flex: 1, gap: spacing.xs },
	mark: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 2 },
	markRule: { flex: 1, height: StyleSheet.hairlineWidth },
	jump: { position: 'absolute', right: 14, bottom: 10 }
});
