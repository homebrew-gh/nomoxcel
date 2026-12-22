import { VersionGraph } from '@start9labs/start-sdk'
import { v_0_2_0_0 } from './v0.2.0.0'
import { v_0_2_1_0 } from './v0.2.1.0'
import { v_0_2_2_0 } from './v0.2.2.0'
import { v_0_2_3_0 } from './v0.2.3.0'

export const versionGraph = VersionGraph.of({
  current: v_0_2_3_0,
  other: [v_0_2_0_0, v_0_2_1_0, v_0_2_2_0],
})
