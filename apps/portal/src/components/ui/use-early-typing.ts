'use client';
import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ChangeEvent,
  type ForwardedRef,
  type RefObject,
} from 'react';

type InputProps = {
  readonly value?: unknown;
  readonly onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
};

/**
 * Keeps what a person typed before the scripts of the page were ready (F-210, F-231). The browser
 * still holds that text when React takes the field over, but the form's own state is empty, so the
 * next render would wipe it. This hands the text to `onChange` once, before anything else renders.
 *
 * Returns the ref for the input. The caller's own ref gets the same element.
 */
export function useEarlyTyping(
  { value, onChange }: InputProps,
  ref: ForwardedRef<HTMLInputElement>,
): RefObject<HTMLInputElement | null> {
  const input = useRef<HTMLInputElement | null>(null);
  const first = useRef({ value, onChange });
  useImperativeHandle(ref, () => input.current as HTMLInputElement, []);

  useLayoutEffect(() => {
    const node = input.current;
    const { value: shown, onChange: change } = first.current;
    if (!node || shown === undefined || shown === null || node.value === String(shown)) return;
    change?.({ target: node, currentTarget: node } as ChangeEvent<HTMLInputElement>);
  }, []);

  return input;
}
