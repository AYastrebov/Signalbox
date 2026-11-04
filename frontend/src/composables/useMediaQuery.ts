import { shallowRef, onScopeDispose } from 'vue'

/** Reactive `matchMedia`. False where matchMedia doesn't exist (tests, SSR). */
export function useMediaQuery(query: string) {
  const matches = shallowRef(false)
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return matches
  const mql = window.matchMedia(query)
  matches.value = mql.matches
  const onChange = (e: MediaQueryListEvent) => {
    matches.value = e.matches
  }
  mql.addEventListener('change', onChange)
  onScopeDispose(() => mql.removeEventListener('change', onChange))
  return matches
}
