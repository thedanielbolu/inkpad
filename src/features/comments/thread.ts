/**
 * Singleton access to the comment thread popover, so other features (markup, draw) can open the
 * thread of one of their objects (double-click, "Add Comment…").
 */
import type { PopoverFocus, ThreadPopover } from './popover';

let pop: ThreadPopover | null = null;

export function setPopover(p: ThreadPopover) {
  pop = p;
}

/** Open the comment popover for an object (no-op before the comments feature is installed). */
export function openThread(id: string, focus: PopoverFocus = 'text') {
  pop?.open(id, { focus });
}

export function closeThread(commit = true) {
  pop?.close(commit);
}

export function threadOpenFor(id?: string) {
  return !!pop?.isOpen(id);
}
