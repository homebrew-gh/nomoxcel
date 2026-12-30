import { sdk } from '../sdk'
import { setDependencies } from '../dependencies'
import { setInterfaces } from '../interfaces'
import { versionGraph } from '../versions'
import { actions } from '../actions'
import { createAdmin } from '../actions/accounts'
import { restoreInit } from '../backups'
import { asksForFirstAccount } from '../firstAccount'
import { i18n } from '../i18n'

/** StartOS holds the start until the account is made. */
const askForFirstAccount = sdk.setupOnInit(async (effects, kind) => {
  if (!asksForFirstAccount(kind)) return
  await sdk.action.createOwnTask(effects, createAdmin, 'critical', {
    reason: i18n('Create your account before starting NoMoXcel.'),
  })
})

export const init = sdk.setupInit(
  restoreInit,
  versionGraph,
  setInterfaces,
  setDependencies,
  actions,
  askForFirstAccount,
)

export const uninit = sdk.setupUninit(versionGraph)
