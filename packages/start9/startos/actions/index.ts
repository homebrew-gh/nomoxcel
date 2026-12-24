import { sdk } from '../sdk'
import { createAdmin, reclaimAccount } from './accounts'
import { chooseAddress } from './address'
import { removeOldKey } from './oldKey'

export const actions = sdk.Actions.of()
  .addAction(createAdmin)
  .addAction(chooseAddress)
  .addAction(reclaimAccount)
  .addAction(removeOldKey)
