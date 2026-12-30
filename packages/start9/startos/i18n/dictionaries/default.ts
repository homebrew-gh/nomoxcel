export const DEFAULT_LANG = 'en_US'

const dict = {
  'Starting NoMoXcel': 0,
  'Web UI': 1,
  'The NoMoXcel web UI is ready': 2,
  'The NoMoXcel web UI is not ready': 3,
  'NoMoXcel web interface': 4,
  'Create your account before starting NoMoXcel.': 5,
} as const

export type I18nKey = keyof typeof dict
export type LangDict = Record<(typeof dict)[I18nKey], string>
export default dict
