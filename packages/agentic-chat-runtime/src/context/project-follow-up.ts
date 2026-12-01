// packages/agentic-chat-runtime/src/context/project-follow-up.ts
// The last delivered assistant message owns the interview. A later message without
// this metadata ends it, including when the user changes project or resumes ordinary chat.
export const PROJECT_FOLLOW_UP = 'project_follow_up';
export const MAX_PROJECT_QUESTIONS = 3;
export const PROJECT_QUESTION_TOPICS = [
	'outcome',
	'audience',
	'scope',
	'success_criteria',
	'current_progress',
	'first_action',
	'blocker',
	'dependency',
	'timing',
	'resources',
	'ownership'
] as const;

type QuestionTopic = (typeof PROJECT_QUESTION_TOPICS)[number];
export type ProjectQuestion = { topic: QuestionTopic; question: string; inputKey?: string };
export type ProjectFollowUp = {
	projectId: string;
	questions: ProjectQuestion[];
	/** Older sessions recorded only broad topics. New turns remember individual facts. */
	settledTopics: QuestionTopic[];
	settledInputs?: string[];
};

export function isProjectInputKey(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length <= 64 &&
		/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(value)
	);
}

export function readProjectInputKeys(value: unknown): string[] | null {
	if (!Array.isArray(value) || value.length > 48 || !value.every(isProjectInputKey)) return null;
	return [...new Set(value)];
}

export function readProjectQuestion(value: unknown): ProjectQuestion | null {
	if (!value || typeof value !== 'object' || !('topic' in value) || !('question' in value))
		return null;
	const topic = PROJECT_QUESTION_TOPICS.find((entry) => entry === value.topic);
	if (!topic || typeof value.question !== 'string') return null;
	const question = value.question.trim();
	// Validate the shape of this structured field: one line, one question terminator.
	if (!question || question.length > 240 || !/^[^\r\n?？؟]+[?？؟]$/u.test(question)) return null;
	if ('inputKey' in value)
		return isProjectInputKey(value.inputKey)
			? { topic, question, inputKey: value.inputKey }
			: null;
	return { topic, question };
}

export function readProjectFollowUp(
	value: unknown,
	projectId: string | null
): ProjectFollowUp | null {
	if (
		!projectId ||
		!value ||
		typeof value !== 'object' ||
		!('projectId' in value) ||
		value.projectId !== projectId ||
		!('questions' in value) ||
		!Array.isArray(value.questions) ||
		value.questions.length === 0 ||
		value.questions.length > MAX_PROJECT_QUESTIONS
	)
		return null;
	const questions: ProjectQuestion[] = [];
	for (const item of value.questions) {
		const question = readProjectQuestion(item);
		if (
			!question ||
			questions.some((prior) =>
				question.inputKey && prior.inputKey
					? prior.inputKey === question.inputKey
					: prior.topic === question.topic
			)
		)
			return null;
		questions.push(question);
	}
	if (!('settledTopics' in value) || !Array.isArray(value.settledTopics)) return null;
	const settledTopics = readSettledProjectTopics(value.settledTopics);
	if (!settledTopics) return null;
	if (!('settledInputs' in value)) return { projectId, questions, settledTopics };
	const settledInputs = readProjectInputKeys(value.settledInputs);
	return settledInputs ? { projectId, questions, settledTopics, settledInputs } : null;
}

export function readSettledProjectTopics(value: unknown): QuestionTopic[] | null {
	if (!Array.isArray(value) || value.length > PROJECT_QUESTION_TOPICS.length) return null;
	const topics = PROJECT_QUESTION_TOPICS.filter((topic) => value.includes(topic));
	return topics.length === value.length ? topics : null;
}
