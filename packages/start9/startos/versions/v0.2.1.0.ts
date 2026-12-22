import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const v_0_2_1_0 = VersionInfo.of({
  version: '0.2.1:0',
  releaseNotes: {
    en_US:
      'Insights hub (LTCG ladder, net proceeds, safe withdrawal, tax profile and impact, Form 8949/TurboTax export, BTC loan stress test, wealth projector, savings goals). Buy/Spend split into Purchases and Spends tabs. CSV mass import for purchases. Summary filters and tax profile sync via relay.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
