import { storeJson } from '../fileModels/store.json'
import { sdk } from '../sdk'
import { uiAddresses } from '../utils'

const { InputSpec, Value } = sdk

const AUTO = 'auto'

/**
 * The server answers at every address StartOS gives the web UI. This picks the one it builds
 * links from: invitations, password resets and pairing.
 */
export const chooseAddress = sdk.Action.withInput(
  'choose-address',

  async () => ({
    name: 'Choose Link Address',
    description:
      'NoMoXcel works at every address this server has (at home, through StartTunnel, over Tor). Pick the one to put in invitation and password-reset links. Automatic uses a public domain if you added one, else this server’s .local address.',
    warning: 'The server restarts.',
    allowedStatuses: 'any',
    group: 'Access',
    visibility: 'enabled',
  }),

  async ({ effects }) => {
    const addresses = (await uiAddresses(effects).once()) ?? []
    const values: Record<string, string> = {
      [AUTO]: `Automatic (${addresses[0] ?? 'none yet'})`,
    }
    for (const a of addresses) values[a] = a
    return InputSpec.of({
      address: Value.select({
        name: 'Address',
        description: 'The address links should open, for everyone you invite.',
        default: AUTO,
        values,
      }),
    })
  },

  async () => {
    const s = await storeJson.read().once()
    return { address: s?.publicUrl || AUTO }
  },

  async ({ effects, input }) => {
    await storeJson.merge(effects, {
      publicUrl: input.address === AUTO ? '' : input.address,
    })
    return null
  },
)
