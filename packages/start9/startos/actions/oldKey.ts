import { removeOldFiles } from '../oldFiles'
import { sdk } from '../sdk'

const { InputSpec, Value } = sdk

/**
 * The upgrade leaves the old files alone, and the new server never reads them. Removing them is a
 * step of its own, because the sealed key in them may be someone's only copy.
 */
export const removeOldKey = sdk.Action.withInput(
  'remove-old-key',

  async () => ({
    name: 'Remove Old Key',
    description:
      'Deletes what NoMoXcel 0.2 left on this server: your Nostr key (locked with your old passphrase) and its relay settings. NoMoXcel no longer uses them.',
    warning:
      'This can’t be undone. Be sure your key is also in a signer app or another backup.',
    allowedStatuses: 'any',
    group: 'Clean Up',
    visibility: 'enabled',
  }),

  InputSpec.of({
    saved: Value.toggle({
      name: 'My key is saved somewhere else',
      description:
        'For example in Amber, a browser extension or a written backup.',
      default: false,
    }),
  }),

  async () => null,

  async ({ input }) => {
    const removed = await removeOldFiles(
      (name) => sdk.volumes.main.subpath(name),
      input.saved,
    )
    return {
      version: '1',
      title: removed ? 'Old key removed' : 'Nothing to remove',
      message: removed
        ? 'It is gone from this server. StartOS backups made before now still hold it.'
        : 'This server has no files from NoMoXcel 0.2.',
      result: null,
    }
  },
)
