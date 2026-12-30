import { setupManifest } from '@start9labs/start-sdk'
import { installAlert, long, short, uninstallAlert, updateAlert } from './i18n'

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
      // `make x86-import` swaps this for a local image (scripts/pack-local-image.sh).
      source: {
        dockerBuild: {
          dockerfile: 'packages/start9/image/Dockerfile',
          workdir: '../..',
        },
      },
      arch: ['x86_64', 'aarch64'],
    },
  },
  alerts: {
    install: installAlert,
    update: updateAlert,
    uninstall: uninstallAlert,
    restore: null,
    start: null,
    stop: null,
  },
  dependencies: {
    mempool: {
      description:
        'Optional: when installed, NoMoXcel gets the bitcoin price from your own Mempool before asking mempool.space.',
      optional: true,
      s9pk: null,
      metadata: {
        title: 'Mempool',
        icon: '../assets/mempool.svg',
      },
    },
    'nostr-rs-relay': {
      description:
        'Optional: when installed, NoMoXcel can send its notices through your own relay, as private Nostr messages.',
      optional: true,
      s9pk: null,
      metadata: {
        title: 'Nostr RS Relay',
        icon: '../icon.svg',
      },
    },
  },
})
