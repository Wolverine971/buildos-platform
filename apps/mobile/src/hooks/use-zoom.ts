// apps/mobile/src/hooks/use-zoom.ts
//
// The chat's screens read as one zoom, as on the website (chat-zoom.ts there): picking
// something grows the next screen out of what you tapped, going up a step settles the wider
// screen in from around where you were. React Native's own Animated (native driver), no extra
// library. Reduce Motion: screens just change.
import { type ComponentRef, useCallback, useMemo, useRef } from 'react';
import { Animated, Easing, type LayoutChangeEvent, View } from 'react-native';

import { useReducedMotion } from '@/providers/theme-provider';

export type ZoomDirection = 'in' | 'out' | 'fade';
/** A point on screen (window coordinates), e.g. a tap's pageX / pageY. */
export type ZoomOrigin = { x: number; y: number } | null | undefined;

const EASE = Easing.bezier(0.22, 1, 0.36, 1);
const START: Record<ZoomDirection, number> = { in: 0.4, out: 1.4, fade: 0.97 };

export function useZoom() {
	const reduceMotion = useReducedMotion();
	const scale = useRef(new Animated.Value(1)).current;
	const shiftX = useRef(new Animated.Value(0)).current;
	const shiftY = useRef(new Animated.Value(0)).current;
	const opacity = useRef(new Animated.Value(1)).current;
	const stageRef = useRef<ComponentRef<typeof View>>(null);
	const box = useRef({ x: 0, y: 0, width: 0, height: 0 });

	const onLayout = useCallback((_event: LayoutChangeEvent) => {
		stageRef.current?.measureInWindow((x, y, width, height) => {
			box.current = { x, y, width, height };
		});
	}, []);

	/**
	 * Call alongside the state change that swaps the screen. The new screen starts scaled
	 * around `origin` (React Native scales around the center, so a matching shift keeps the
	 * origin still) and settles to full size.
	 */
	const zoom = useCallback(
		(direction: ZoomDirection, origin?: ZoomOrigin) => {
			if (reduceMotion) return;
			const { x, y, width, height } = box.current;
			const start = START[direction];
			const dx = origin && width ? origin.x - (x + width / 2) : 0;
			const dy = origin && height ? origin.y - (y + height / 2) : 0;
			[scale, shiftX, shiftY, opacity].forEach((value) => value.stopAnimation());
			scale.setValue(start);
			shiftX.setValue(dx * (1 - start));
			shiftY.setValue(dy * (1 - start));
			opacity.setValue(0);
			const duration = direction === 'fade' ? 220 : 300;
			const to = (value: Animated.Value, toValue: number) =>
				Animated.timing(value, { toValue, duration, easing: EASE, useNativeDriver: true });
			Animated.parallel([to(scale, 1), to(shiftX, 0), to(shiftY, 0), to(opacity, 1)]).start();
		},
		[opacity, reduceMotion, scale, shiftX, shiftY]
	);

	const style = useMemo(
		() => ({
			flex: 1,
			opacity,
			transform: [{ translateX: shiftX }, { translateY: shiftY }, { scale }]
		}),
		[opacity, scale, shiftX, shiftY]
	);

	return { zoom, style, stageRef, onLayout };
}
