const slugOf = (title: string) =>
  title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'home'

/** `nomoxcel bootstrap` for the first account. The password goes in on stdin; the key is an extra. */
export const firstAccountArgs = (a: {
  username: string
  household: string
  npub: string | null
}): string[] => [
  ...[
    'bootstrap',
    '--username',
    a.username,
    '--household',
    slugOf(a.household),
    '--title',
    a.household.trim(),
  ],
  '--password-stdin',
  ...(a.npub ? ['--npub', a.npub] : []),
]
