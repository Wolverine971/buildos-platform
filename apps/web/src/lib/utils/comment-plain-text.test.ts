// apps/web/src/lib/utils/comment-plain-text.test.ts
import { describe, expect, it } from 'vitest';
import { commentPlainText } from './comment-plain-text';

describe('commentPlainText', () => {
	it('turns people mentions into @names and other references into labels', () => {
		expect(
			commentPlainText('[[user:2f3a-11|Ana]] can you check [[task:9b1c-22|the venue task]]?')
		).toBe('@Ana can you check the venue task?');
	});

	it('leaves plain text alone', () => {
		expect(commentPlainText('Venue is booked for Friday.')).toBe('Venue is booked for Friday.');
	});
});
