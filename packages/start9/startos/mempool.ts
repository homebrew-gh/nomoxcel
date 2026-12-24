/** StartOS Mempool package (optional dependency) — the bitcoin price, and finding transaction ids. */
export const mempoolPackageId = 'mempool'
export const mempoolInterfaceId = 'webui'
export const mempoolInternalPort = 8080
export const mempoolInternalUrl = `http://${mempoolPackageId}.startos:${mempoolInternalPort}`
