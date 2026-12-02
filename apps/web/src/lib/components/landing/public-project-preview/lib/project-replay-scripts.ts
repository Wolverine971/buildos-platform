// apps/web/src/lib/components/landing/public-project-preview/lib/project-replay-scripts.ts
// Scripted passages accompany real documents in the public examples.
import { FADING_CROWN_PROJECT_ID } from '../../home-variants/fading-crown';
import { HAIL_MARY_PROJECT_ID } from './public-project-types';

export interface ReplaySource {
	id: string;
	title: string;
	body: string;
}

interface ProjectScript {
	question: string;
	query: string;
	intent: string;
	sources: [ReplaySource, ReplaySource];
	answer: (first: string, second: string) => string;
	brainDump: string;
	task: { title: string; body: string };
}

export const scripts: Partial<Record<string, ProjectScript>> = {
	[FADING_CROWN_PROJECT_ID]: {
		question: 'I’m about to draft the ferry scene in chapter 13. What should I have open?',
		query: 'chapter 13 ferry scene and magic rules',
		intent: 'Find the scene outline and check the limits on Isolde’s magic',
		sources: [
			{
				id: '8b7543a0-b21b-44ac-823e-c16ce5135e87',
				title: 'Ch. 13 beats',
				body: 'Chapter 13 opens at the ferry. The beats give the writer a starting point for drafting the crossing.'
			},
			{
				id: '575b8187-9fe8-4ea4-84e8-8085377e9ed0',
				title: 'Magic system rules v2',
				body: 'Isolde is losing her magic as the wards fail. Use the revised rules to check what she can still do in a scene.'
			}
		],
		answer: (beats, rules) =>
			`Open **${beats}** at the ferry scene and draft the crossing from there. Keep **${rules}** beside it. When Isolde reaches for her magic, check what she can still do before that choice determines how she gets across.`,
		brainDump:
			'One thing before I forget. When I finish the ferry scene, remind me to check it against the new magic rules.',
		task: {
			title: 'Check the ferry scene against the revised magic rules',
			body: 'After drafting chapter 13, reread each use of Isolde’s magic alongside the current rules.'
		}
	},
	'55555555-5555-5555-5555-555555555555': {
		question: 'How should I introduce Feyre and Prythian in the reader’s guide?',
		query: 'Feyre survival and Prythian courts',
		intent: 'Find Feyre’s character note and the guide to the courts',
		sources: [
			{
				id: '55558888-0002-0002-0001-000000000001',
				title: 'Feyre Survival Quote',
				body: 'Feyre’s need to provide for her family gives the opening a personal stake. It is a way into her perspective for a first-time reader.'
			},
			{
				id: '55558888-0005-0001-0001-000000000001',
				title: 'Prythian Map and Court Guide',
				body: 'The map and court guide orient readers as Feyre crosses into Prythian and encounters its courts.'
			}
		],
		answer: (feyre, map) =>
			`Start with Feyre trying to feed her family. **${feyre}** gives you a reason to care where she goes next. Bring in **${map}** when she crosses into Prythian and introduce each court as she encounters it.`,
		brainDump:
			'I keep trying to explain all the courts on page one. Can you give me a revision task for the opening?',
		task: {
			title: 'Revise the reader’s guide opening around Feyre',
			body: 'Open with Feyre’s family, then add the first map reference when she enters Prythian.'
		}
	},
	'44444444-4444-4444-4444-444444444444': {
		question:
			'Where can I compare the original plan for the novels with the history of Westeros?',
		query: 'trilogy proposal and Westeros history',
		intent: 'Trace the early pitch and find the companion history',
		sources: [
			{
				id: '44444444-0001-0001-0001-000000000005',
				title: 'Original Trilogy Proposal',
				body: 'The early proposal presents the story as a trilogy. It records how the author described the shape of the series at the pitch stage.'
			},
			{
				id: '44444444-0001-0002-0001-000000000005',
				title: 'The World of Ice and Fire',
				body: 'This companion history gives the families and kingdoms of Westeros a past extending beyond the events of the novels.'
			}
		],
		answer: (pitch, history) =>
			`Start with **${pitch}** for the shape of the story Martin first pitched. Then turn to **${history}** for the dynasties and kingdoms behind that story. Compare the role each family had in the pitch with the history its characters inherit.`,
		brainDump: 'I want to write that comparison while it’s fresh. Can you put it on my list?',
		task: {
			title: 'Compare the trilogy pitch with the history of Westeros',
			body: 'Choose one family and compare its place in the early pitch with its background in the companion history.'
		}
	},
	'11111111-1111-1111-1111-111111111111': {
		question: 'When did the colonies declare independence, and when did Britain recognize it?',
		query: 'declaration of independence and peace treaty',
		intent: 'Check the declaration and the diplomatic recognition that followed',
		sources: [
			{
				id: '88881111-0003-0002-0001-000000000001',
				title: 'Declaration of Independence',
				body: 'On July 4, 1776, Congress adopted the declaration announcing that the thirteen colonies considered themselves independent states.'
			},
			{
				id: '88881111-0003-0004-0001-000000000001',
				title: 'Treaty of Paris 1783',
				body: 'The peace treaty signed on September 3, 1783 included Britain’s formal recognition of the United States.'
			}
		],
		answer: (declaration, treaty) =>
			`Congress adopted the **${declaration}** on **July 4, 1776**. Britain formally recognized the United States in the **${treaty}**, signed **September 3, 1783**. The two documents mark events seven years apart.`,
		brainDump:
			'My timeline rolls those into one event. Remind me to give each document its own entry.',
		task: {
			title: 'Separate declaration and recognition on the timeline',
			body: 'Add a July 1776 entry for the declaration and a September 1783 entry for the treaty. Link each entry to its document.'
		}
	},
	'22222222-2222-2222-2222-222222222222': {
		question:
			'Which two photos should we hang together to show how Apollo astronauts saw Earth?',
		query: 'Apollo photographs of Earth',
		intent: 'Compare the views of Earth from Apollo 8 and Apollo 17',
		sources: [
			{
				id: '22222222-0005-0001-0001-000000000001',
				title: 'Earthrise Photograph',
				body: 'Apollo 8 photographed Earth appearing above the lunar horizon in 1968. The Moon’s gray surface fills the foreground.'
			},
			{
				id: '22222222-0013-0001-0002-000000000001',
				title: 'Blue Marble Photograph',
				body: 'The Apollo 17 crew photographed Earth on the way to the Moon in 1972. The frame shows a sunlit disk with clouds, oceans and land.'
			}
		],
		answer: (earthrise, marble) =>
			`Hang **${earthrise}** beside **${marble}**. In the Apollo 8 image, the Moon’s gray horizon gives Earth a place in the scene. In the Apollo 17 image, Earth fills the frame as a sunlit disk. Caption them **1968** and **1972** so visitors can follow the change in viewpoint.`,
		brainDump:
			'Before we print the wall labels, I need someone to check the mission and year under each photo. Can you capture that?',
		task: {
			title: 'Check the mission and year on both Earth photo labels',
			body: 'Compare the Earthrise label with Apollo 8 in 1968 and the Blue Marble label with Apollo 17 in 1972 before sending them to print.'
		}
	},
	[HAIL_MARY_PROJECT_ID]: {
		question: 'If Rocky writes 10, does he mean ten? Which notes should I check?',
		query: 'Eridian',
		intent: 'Find the language notes and check how Eridian numbers work',
		sources: [
			{
				id: '33333333-0003-0002-0001-000000000005',
				title: 'Eridian-Human Dictionary',
				body: 'Rocky speaks in musical chords. Grace pairs the sounds with English words in a shared dictionary. Translating a word for a quantity still leaves the number itself to interpret.'
			},
			{
				id: '33333333-0003-0006-0001-000000000005',
				title: 'Eridian Numbering System Analysis',
				body: 'Eridian numerals use base six. The written digits 10 represent six in decimal. Converting a number and confirming its unit are separate checks.'
			}
		],
		answer: (dictionary, numbers) =>
			`Rocky means **six**. His notation uses base six, so 10 is one group of six and zero ones. The **${dictionary}** helps Grace translate the words. The **${numbers}** explains how to interpret the digits.`,
		brainDump:
			'Quick brain dump. I converted Rocky’s distance, but I forgot to ask what units he used. Can you make that a task before I put it in the flight log?',
		task: {
			title: 'Confirm Rocky’s distance units before updating the flight log',
			body: 'Ask Rocky which unit he used, then record the converted distance and its unit together in the flight log.'
		}
	},
	'66666666-6666-6666-6666-666666666666': {
		question:
			'Which records should I bring to a discussion of the scientists’ ethical concerns in 1945?',
		query: 'scientists’ report and petition',
		intent: 'Find the committee report and the scientists’ petition',
		sources: [
			{
				id: '88886666-0001-0002-0000-000000000001',
				title: 'Franck Report',
				body: 'In June 1945, a committee chaired by James Franck set out concerns about international trust and the political consequences of nuclear weapons.'
			},
			{
				id: '88886666-0001-0003-0000-000000000001',
				title: 'Szilard Petition',
				body: 'In July 1945, scientists signed a petition addressed to President Truman asking him to consider the moral responsibility involved in his decision.'
			}
		],
		answer: (report, petition) =>
			`Bring the **${report}** and the **${petition}**. The June report asks what the decision would mean for international trust. The July petition addresses the president directly about moral responsibility. Read them together and ask how the change in audience shaped the scientists’ argument.`,
		brainDump:
			'I’d like the group to notice who each document was written for. Add a prep task for our discussion.',
		task: {
			title: 'Prepare a discussion question about the report and petition',
			body: 'Identify the audience of each document and ask how the scientists framed their ethical concerns for those readers.'
		}
	}
};
