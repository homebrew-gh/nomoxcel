import { FileHelper, z } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

/**
 * Package settings kept on the `main` volume (beside the server's data folder, so StartOS
 * backups carry them). `publicUrl` empty means "the best address StartOS publishes".
 */
export const storeJson = FileHelper.json(
  { base: sdk.volumes.main, subpath: 'startos.json' },
  z.object({
    publicUrl: z.string().catch(''),
  }),
)
