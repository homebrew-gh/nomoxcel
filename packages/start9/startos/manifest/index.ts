import { setupManifest } from '@start9labs/start-sdk'
import { long, short } from './i18n'

export const manifest = setupManifest({
  id: 'nomoxcel-utxo',
  title: 'NoMoXcel',
  license: 'MIT',
  packageRepo: 'https://github.com/homebrew-gh/nomoxcel',
  upstreamRepo: 'https://github.com/homebrew-gh/nomoxcel',
  marketingUrl: 'https://github.com/homebrew-gh/nomoxcel',
  donationUrl: null,
  description: { short, long },
  volumes: ['main'],
  images: {
    main: {
      // Default: build from apps/web/Dockerfile during `make x86`.
      // If docker build fails on your host, run `make image-import` first, then
      // temporarily switch to dockerTag (local image, no pull):
      //   source: { dockerTag: 'start9/nomoxcel-utxo/main:0.2.3' },
      source: {
        dockerBuild: {
          workdir: '../../apps/web',
        },
      },
      arch: ['x86_64', 'aarch64'],
    },
  },
  alerts: {
    install: null,
    update: null,
    uninstall: null,
    restore: null,
    start: null,
    stop: null,
  },
  dependencies: {
    'nostr-rs-relay': {
      description:
        'Recommended local Nostr relay for syncing encrypted UTXO metadata between devices.',
      optional: true,
      s9pk: null,
      metadata: {
        title: 'Nostr RS Relay',
        icon: '../icon.svg',
      },
    },
  },
})
