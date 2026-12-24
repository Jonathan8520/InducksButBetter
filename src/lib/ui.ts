import { useSyncExternalStore } from "react";

/** État d'interface non persistant : menu du téléphone, message au site, notifications. */
interface UiState {
  more: boolean;
  report: boolean;
  toasts: { id: number; text: string; tone?: "ok" | "error" }[];
}

let state: UiState = { more: false, report: false, toasts: [] };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const ui = {
  get: () => state,
  set(patch: Partial<UiState>) {
    state = { ...state, ...patch };
    emit();
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  toast(text: string, tone?: "ok" | "error") {
    const id = Date.now() + Math.random();
    ui.set({ toasts: [...state.toasts, { id, text, tone }] });
    setTimeout(() => ui.set({ toasts: state.toasts.filter((t) => t.id !== id) }), 3200);
  },
};

export function useUi<S>(selector: (s: UiState) => S): S {
  return useSyncExternalStore(ui.subscribe, () => selector(state), () => selector(state));
}
