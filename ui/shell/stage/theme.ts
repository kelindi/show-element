import type { Stage } from '../../../engine/stage'

const THEMES: Array<Stage['theme']> = ['system', 'light', 'dark']

export const darkMode = matchMedia('(prefers-color-scheme: dark)')

export const resolvedTheme = (stage: Stage): 'light' | 'dark' => (stage.theme === 'system' ? (darkMode.matches ? 'dark' : 'light') : stage.theme)

export const nextTheme = (theme: Stage['theme']) => THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]

/** The colour behind the preview: the chosen background, or the app's own default for the theme. */
export const shownBackground = (stage: Stage) => stage.background ?? (resolvedTheme(stage) === 'dark' ? '#181818' : '#ffffff')
